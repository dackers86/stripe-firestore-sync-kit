# Function kit design

Status: design, not built

The design adds a ready-made function kit beside the library. The library's public API does not change.

## 1. What the Firebase documentation says (read 26 November 2026; no page showed a last-updated date)

| Fact used here                                                                                                                                                                                                        | Page                                                                                                                                                    |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A function kit is ordinary 2nd gen Cloud Functions; each installed instance is its own codebase                                                                                                                       | [migrate](https://firebase.google.com/docs/extensions/users/migrate)                                                                                    |
| A user installs with `firebase functions:kits:install --package <name>` or `--directory <path>`, then `firebase deploy --only functions:<instance-id>`; `firebase-tools` 15.32.0 or newer                             | [migrate](https://firebase.google.com/docs/extensions/users/migrate), [publisher guide](https://firebase.google.com/docs/extensions/publishers/migrate) |
| The project gets `function-kits/<kit>/source` and `function-kits/<kit>/config-<instance>/.env.<project>`                                                                                                              | [migrate](https://firebase.google.com/docs/extensions/users/migrate)                                                                                    |
| Function names are prefixed `kit-<instance-id>-`                                                                                                                                                                      | [FAQ](https://firebase.google.com/docs/extensions/faq-and-troubleshooting)                                                                              |
| The package declares an exact Node engine (`"22"`, not a range), `main`, `types`, `exports`, `files`; parameter names must never change                                                                               | [publisher guide](https://firebase.google.com/docs/extensions/publishers/migrate)                                                                       |
| Parameters are prompted at deploy and saved to `.env.<project>`; reading one in global scope fails the deploy; each secret is bound to the functions that use it; the emulator reads `.env.local` and `.secret.local` | [configuration](https://firebase.google.com/docs/functions/config-env)                                                                                  |
| A rules deploy overwrites the project's existing rules                                                                                                                                                                | [manage rules](https://firebase.google.com/docs/rules/manage-deploy)                                                                                    |
| One time-to-live field per collection group, set in the console or with `gcloud`                                                                                                                                      | [time-to-live](https://firebase.google.com/docs/firestore/ttl)                                                                                          |

Not found in the pages read: the `firebase.json` entry the install command writes, whether two instances share their secrets, whether the emulators run an installed kit, and what lifecycle hooks may do. Section 1a answers all but the last.

## 1a. Observed locally with `firebase-tools` 15.37.0

Functions emulator, a demo project, a throwaway kit and made-up values; nobody signed in and nothing deployed.

- **The install command is unproven.** `firebase functions:kits:install --directory <path>` stops with `Failed to authenticate` when nobody is signed in, also for a demo project. It has not been run.
- A kit configured by hand runs in the emulator. The shape below is taken from the source of `firebase-tools` 15.37.0, the version this repository pins, and is to be checked again when the pin moves and against what the install command writes once it has run:

```json
{
  "functions": [
    {
      "kit": "<kit-name>",
      "source": "function-kits/<kit-name>/source",
      "instances": { "<instance-id>": "function-kits/<kit-name>/config-<instance-id>" }
    }
  ]
}
```

- Two instances load side by side. Function names are prefixed `kit-<instance-id>-`, `FIREBASE_KIT_INSTANCE_ID` is set, each instance reads `config-<instance-id>/.env.<project>`, and the emulator writes missing values to `config-<instance-id>/.env.local`.
- A text parameter sets the region of a function.
- **Secrets:** the emulator asks for one secret per instance, named `kit-<instance-id>-<NAME>`; this is the naming the same source applies to a deployment, which has not been tried. The local override `.secret.local` is read from the kit's **source** folder, not from the instance's configuration folder, so all instances share it locally.
- **Lists:** a list parameter with an empty list as its default and no value was written as an empty value, and reading it threw (HTTP 500). A text parameter with an empty default and no value reads as an empty string.

## 2. Layout and shared code

```text
src/                      the library (unchanged)
function-kit/
  package.json            second package: engines {"node": "22"}, main lib/index.js, files [lib, rules, README.md]
  src/params.ts           every parameter and secret, declared once
  src/wire.ts             pure: takes values, a database and Stripe client factories, returns the handlers
  src/index.ts            the exported functions; reads values only inside a request
  rules/                  copy of the library's firestore.rules (a test keeps them identical)
  README.md               install, configure, rules, time-to-live, upgrade, uninstall
  test/
```

The kit holds wiring only. It imports the library's public exports and nothing from its internals, depends on the library of the same repository (a `file:` path until publication, when it becomes exactly the same version), and declares `firebase-admin`, `firebase-functions` (7.4.0 or newer) and `stripe` (the library's range) as dependencies. A bug fix is made once, in the library; both packages are versioned and released together.

Until anything is published, tests pack the library with `npm pack` and point a throwaway copy of the kit at that file, so no package registry is asked for either of these two names.

## 3. What it deploys (first version)

| Function                | Type                     | Secrets                                   | Does                                                                                                                                                        |
| ----------------------- | ------------------------ | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stripeWebhook`         | HTTPS                    | `STRIPE_API_KEY`, `STRIPE_WEBHOOK_SECRET` | `createWebhookFunction` with the Firestore event store and the composed handlers: subscriptions, invoices, payments, refund and dispute flags, entitlements |
| `createCheckoutSession` | callable, signed-in user | `STRIPE_API_KEY`                          | `createCheckoutSession` with the Firestore customer store; the user id comes from the verified sign-in only                                                 |
| `createPortalSession`   | callable, signed-in user | `STRIPE_API_KEY`                          | `createPortalSession`; never creates a customer                                                                                                             |

Installed with instance id `stripe`, the webhook is `kit-stripe-stripeWebhook`; the guide shows where to copy its address from.

Not in the first version (each stays available through the library): queued webhook and worker, customer records and tax IDs, unlinked-subscription attach, sign-in triggers, claims, erasure, checkout session records, catalogue sync, payment sheets, backfill.

### Refund and dispute flags

Wired from existing library parts, with no new library work:

```ts
createFlagHandlers({
  stripe: createFlagStripeClient(key),
  flags: createFirestorePaymentFlagStore(db),
  invoiceFlags: createFirestorePaymentFlagStore(db, { collection: 'stripeInvoices' }),
});
```

Event types: `charge.refunded`, `charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed`, `refund.created`, `refund.updated`, `refund.failed`, `charge.refund.updated`. A payment's flags go on its `stripePayments` record. The payment of a subscription invoice has no such record, so its flags go on the invoice record; this needs the user id in the subscription metadata, and without it the event is skipped as `no_user_id`. When the record is not written yet, the handler fails the delivery so that Stripe sends the event again.

### What the kit's README states

- **Entitlements after a refund or dispute:** the kit changes nothing in them. The flag handlers write only the refund and dispute fields on payment and invoice records, and decide nothing about money or access. The entitlement record changes only when Stripe sends `entitlements.active_entitlement_summary.updated`, and then holds the active list fetched from Stripe, or when the customer is deleted (`customer.deleted`), which empties it. Subscription records likewise follow only the state Stripe reports. An application that must remove access after a refund or dispute does that itself, from the flags.
- An invoice with no user id in its subscription metadata is not stored.

## 4. Configuration and secrets

Names are permanent once released.

| Name                                            | Kind         | Default       | Rule                                                                                                                   |
| ----------------------------------------------- | ------------ | ------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `STRIPE_API_KEY`                                | secret       | none          | secret or restricted key; its mode is the kit's mode; refused if publishable or malformed                              |
| `STRIPE_WEBHOOK_SECRET`                         | secret       | none          | the signing secret of this endpoint                                                                                    |
| `SUBSCRIPTION_PRICE_IDS`                        | text         | empty         | price ids sold as subscriptions, separated by spaces                                                                   |
| `PAYMENT_PRICE_IDS`                             | text         | empty         | price ids sold as one-off payments, separated by spaces; the two settings together need at least one id and share none |
| `CHECKOUT_SUCCESS_URLS`, `CHECKOUT_CANCEL_URLS` | text         | empty         | addresses separated by spaces, at least one each; the library's rule: exact https addresses (http for localhost only)  |
| `PORTAL_RETURN_URLS`                            | text         | empty         | same rule                                                                                                              |
| `PORTAL_CONFIGURATION_ID`                       | text         | empty         | empty uses the Dashboard's default                                                                                     |
| `EVENT_RETENTION_DAYS`                          | whole number | 30            | the library's `ttlDays` range                                                                                          |
| `FUNCTIONS_REGION`                              | text         | `us-central1` | region of all three functions                                                                                          |
| `ENFORCE_APP_CHECK`                             | text         | `off`         | `on` or `off`; with `on` the callable functions refuse a call without a verified App Check token; read on each call    |
| `CALLABLE_MAX_INSTANCES`                        | whole number | 10            | 1 to 999; the most instances of each callable function; not applied to the webhook                                     |

Settings that hold several values are text parameters, not list parameters, so that an unset one is read as empty and refused with the fixed error instead of failing while it is read.

The two callable functions do not bind the signing secret, so they neither read nor check it; they refuse a caller who is not signed in before reading any setting.

Collection names are fixed, because the rules depend on them. Values are read per request. A wrong value makes every function answer a fixed `misconfigured` error that names nothing; the function log names the parameter, never its value. No key or secret is logged.

Outside the functions, and therefore manual steps in the guide:

- **Stripe:** create the webhook endpoint with the library's pinned API version and exactly the event types of the five handler groups (the installation guide lists them); save the portal configuration. A restricted key is recommended ([keys](https://docs.stripe.com/keys)); the permissions it needs are issue #349 and are not yet established.
- **Rules:** the kit never deploys rules. The guide gives the rules to merge into the project's own file and says that deploying a rules file replaces what is there.
- **Time-to-live:** one command for `expiresAt` on `stripeEvents`.
- **Projects:** separate Firebase projects for test and live are required. Records do not store the mode, so test and live data in one project could not be told apart. The kit does not enforce this.

## 5. Upgrades and removal

The user updates the npm package in `function-kits/<kit>/source` and deploys again ([best practices](https://firebase.google.com/docs/extensions/migration-best-practices)). A minor version never renames or removes a function or parameter and never moves a collection; any of those is a major version with written steps, because a deploy offers to delete functions that disappeared. Uninstalling removes the functions; stored data, rules, secrets and the Stripe endpoint stay and the guide lists how to remove each.

## 6. Test plan (test mode only)

1. **Unit:** the exported names and their secret bindings; each parameter rule, including overlapping price settings; every setting with several values, left unset or empty, answers the fixed error and never throws while it is read; wrong values answer the fixed error with no value in it; no read at load time; App Check is off by default and, when on, refuses a call without a token; the cap is on the callable functions; the rules copy equals the library's.
2. **Wiring:** `wire.ts` with fake Stripe clients and made-up key-shaped strings built at run time: a signed event reaches every handler of its type once; the webhook's event types equal the listed ones; each refund and dispute type flags a payment record and a subscription invoice record, skips without a user id and fails the delivery while the record is missing; entitlement and subscription records are untouched by those events; a repeat is not applied twice; mode mismatches write nothing (needs #345 and #346).
3. **Emulators, demo project:** in an empty folder, copy the packed kit to `function-kits/<kit-name>/source`, write the `firebase.json` entry of section 1a by hand, set made-up values in the instance's `.env.local` and the source folder's `.secret.local`, start the emulators with one setting left unset and see the fixed error, then send locally signed events and call both callables signed in and signed out. Calls to Stripe are not made here.
4. **Stripe test mode:** on a maintainer's machine only, with a sandbox key: checkout and portal addresses come back and a real test event is applied. No live key or object.
5. **Not covered:** a deployed project, live behaviour, restricted-key permissions, upgrade from an earlier kit version (none exists), and the install command itself, which stays unproven until someone who is signed in runs it.

## 7. Build steps

| Step | Change                                                                                                                             | Needs     |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------- | --------- |
| 0    | Local trial of a kit configured by hand (section 1a); the install command is not covered                                           | this page |
| 1    | Package skeleton, parameters, validation, unit tests                                                                               | 0, #344   |
| 2    | Webhook wiring and its tests                                                                                                       | 1, #345   |
| 3    | Checkout and portal callables and their tests                                                                                      | 1, #346   |
| 4    | Rules copy, time-to-live step, pack and engine checks in `npm run ci`                                                              | 2, 3      |
| 5    | Guide proved from an empty folder (#356); it states that the install command is unproven until someone who is signed in has run it | 4         |

Steps 1 to 4 are #355, one pull request each.

## 8. Choices made here

- Two packages, so that the library stays free of parameters and secrets. The second package name is not chosen or checked (#360, #361).
- The first version includes the refund and dispute flags, because a recorded payment must also show its refund or dispute.
- The secret holding the API key is `STRIPE_API_KEY` (the library's samples use `STRIPE_KEY`).
