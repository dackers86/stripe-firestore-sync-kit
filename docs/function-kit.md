# Function kit

> [!IMPORTANT]
> ⚠️ **This is an independent community project.** It is not affiliated with, endorsed by or maintained by Stripe or Google. Stripe, Firebase and Firestore are trademarks of their respective owners.

The kit is the main entry of the package `@dacks_developer/stripe-firestore-sync-kit`: an install by name deploys its three functions, and [the setup page](function-kit-setup.md) shows how. It exports `stripeWebhook`, which handles subscriptions, invoices, payments, refund and dispute flags and entitlements, and the callables `createCheckoutSession` and `createPortalSession` for a signed-in user. The callable functions do no rate limiting, and require App Check only when it is turned on. Use separate Firebase projects for test and live: records do not store the mode, so one project must never hold both.

**Customers and subscribers from before the install** are not loaded by the webhook: a subscription, entitlement or invoice record appears when Stripe next sends an event for it. [Moving existing customers](installation-guide.md#moving-existing-customers) gives the steps for loading them, including the entitlements step.

## Install

You need a Firebase project, Node.js 22 or later ([requirements](installation-guide.md#before-you-install)) and firebase-tools 15.32.0 or later. In the project folder:

```sh
firebase functions:kits:install --package @dacks_developer/stripe-firestore-sync-kit@next
```

For a script or a CI job, the non-interactive flags (`--force` and `--no-configure`) and the secrets of a deployed instance are in [the setup page](function-kit-setup.md). The command installs the package into `function-kits/<kit>/source`, asks for the name of the kit and of an instance, writes the instance's settings under `function-kits/<kit>/config-<instance>/` and adds the kit to `firebase.json`. It lists the functions that the first deploy creates, `kit-<instance>-stripeWebhook` among them. The package is not one of Firebase's own kits, so the command shows a warning and asks you to confirm. Then set the settings and secrets as [the setup page](function-kit-setup.md) lists them, and deploy the instance.

## Try a change from the repository

To use a change that is not released, write an installable folder from a clone of the repository. It is the folder that an install by name writes, with the package packed from the clone instead of one from a registry.

1. In the repository: `npm ci && npm run build`.
2. Write the folder; it must be new or empty:

```sh
npm run kit:bundle -- PROJECT/function-kits/stripe/source
```

It holds the files that the install writes from the templates of the Firebase CLI (a package file, the TypeScript settings and an entry that re-exports the kit), the packed package as a local file, a lock file taken from the repository's, and an `.npmrc` that switches off npm's audit and funding requests.

3. In that folder, install and build without any edit:

```sh
npm ci --no-audit --no-fund
npm run build
```

Keep the `.npmrc`: a later plain `npm install` in this folder, such as one a tool runs, would otherwise send an audit request.

4. In your Firebase project, write `firebase.json` with the kit entry (the shape is from Firebase CLI 15.37.0; this repository now pins 16.0.1):

```json
{
  "functions": [
    {
      "kit": "stripe",
      "source": "function-kits/stripe/source",
      "instances": { "stripe": "function-kits/stripe/config-stripe" }
    }
  ],
  "firestore": { "rules": "firestore.rules" },
  "emulators": {
    "functions": { "port": 5001 },
    "firestore": { "port": 8080 },
    "singleProjectMode": true
  }
}
```

5. Write the settings in `function-kits/stripe/config-stripe/.env`. Deploy reads this file; the emulator reads it too, and it writes any missing defaults into `.env.local`, which deploy does not read:

```text
SUBSCRIPTION_PRICE_IDS=price_REPLACE_ME
PAYMENT_PRICE_IDS=
CHECKOUT_SUCCESS_URLS=http://localhost:3000/done
CHECKOUT_CANCEL_URLS=http://localhost:3000/cancel
PORTAL_RETURN_URLS=http://localhost:3000/account
ENFORCE_APP_CHECK=off
CALLABLE_MAX_INSTANCES=10
FUNCTION_DEFAULT_REGION=us-central1
```

6. Write the secrets in `function-kits/stripe/source/.secret.local` with the plain names. Use a test-mode key (`sk_test_`) and the signing secret of a test endpoint (`whsec_`). `ERASED_MARK_KEY` is a random value of at least 16 characters that you make up.

```text
STRIPE_API_KEY=sk_test_REPLACE_ME
STRIPE_WEBHOOK_SECRET=whsec_REPLACE_ME
ERASED_MARK_KEY=REPLACE_ME_with_a_random_value
```

7. Merge the package's `firestore.rules` into your project's rules file. A rules deploy replaces what is there. Before you merge, check your own rules: Firestore grants a request when any rule allows it, so a broad allow in your file (for example on `{document=**}`) opens what the kit closes. Narrow any such rule first ([rules structure](https://firebase.google.com/docs/firestore/security/rules-structure)).

8. Start the emulators with `firebase emulators:start --only functions,firestore --project demo-<name>` and wait for `All emulators ready`. The [setup page](function-kit-setup.md) (in the repository) has the webhook check and the rest of the steps.

## Region

The kit sets no region of its own: its functions deploy to the region that the global options of the project's source folder give them.

- A kit installed by name with `firebase functions:kits:install --package <name>` gets a source folder with a `FUNCTION_DEFAULT_REGION` setting, and the install asks for its value ([installing a kit](https://firebase.google.com/docs/extensions/migration-best-practices)). To change it, edit that value in the instance's `.env` file and deploy again.
- The folder that `npm run kit:bundle` writes holds the same wrapper, so it has the same `FUNCTION_DEFAULT_REGION` setting. Give it a value in the instance's settings file.

## Settings

Each setting is a text or number parameter of the instance. A list is separated by spaces, so an unset one reads as empty. The names and defaults are those of the kit's parameters; a test checks this table against them.

### You must set

These have no working default: a callable function answers `misconfigured` while a price or a page list is empty.

| Setting                  | Default                                                                                | Format                                                                  | Example                       |
| ------------------------ | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------- |
| `SUBSCRIPTION_PRICE_IDS` | empty (at least one price is needed here or in `PAYMENT_PRICE_IDS`)                    | price ids, separated by spaces; a price is in one of the two lists only | `price_123 price_456`         |
| `PAYMENT_PRICE_IDS`      | empty                                                                                  | price ids for one-time payments, separated by spaces                    | `price_789`                   |
| `CHECKOUT_SUCCESS_URLS`  | empty, but required: an empty list makes the callable functions answer `misconfigured` | page addresses, separated by spaces                                     | `https://example.com/done`    |
| `CHECKOUT_CANCEL_URLS`   | empty, but required: an empty list makes the callable functions answer `misconfigured` | page addresses, separated by spaces                                     | `https://example.com/cancel`  |
| `PORTAL_RETURN_URLS`     | empty, but required: an empty list makes the callable functions answer `misconfigured` | page addresses, separated by spaces                                     | `https://example.com/account` |

The function kit has no product catalogue: it deploys no catalogue handlers, and nothing publishes your products or prices to the client. For a client-readable price list, use the library ([client-readable catalogue](client-readable-catalogue.md)).

### Set when you use this function

Each is off or unset by default; set it only when you use what it names.

| Setting                     | Default                                                                        | Format                                                                                                                        | Example       |
| --------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- | ------------- |
| `PORTAL_CONFIGURATION_ID`   | empty, which leaves the configuration out and uses Stripe's default            | one portal configuration id from the same mode as the key                                                                     | `bpc_...`     |
| `AUTOMATIC_TAX`             | `off`                                                                          | `on` or `off`: Stripe calculates tax for each checkout                                                                        | `on`          |
| `ALLOW_PROMOTION_CODES`     | `off`                                                                          | `on` or `off`: the buyer can enter a promotion code at checkout                                                               | `on`          |
| `CONFIRM_PAYMENTS`          | not set: off                                                                   | `on` or `off`: the confirm function also confirms a one-off payment session; only read when `ENABLE_CONFIRM_CHECKOUT` is `on` | `on`          |
| `ENABLE_CONFIRM_CHECKOUT`   | not set: no `confirmCheckoutSession` function is deployed                      | `on` adds the callable that confirms a checkout session; anything else leaves it out                                          | `on`          |
| `ENABLE_SCHEDULED_BACKFILL` | not set: no scheduled function and no Cloud Scheduler job                      | `on` adds `recoverMissedEvents`, which runs every six hours; anything else leaves it out                                      | `on`          |
| `ENFORCE_APP_CHECK`         | `off`                                                                          | `on` or `off`                                                                                                                 | `on`          |
| `FUNCTION_DEFAULT_REGION`   | no default in the kit: the install asks, or the instance's `.env` file sets it | a Google Cloud region                                                                                                         | `us-central1` |

### Tuning

The defaults suit most instances.

| Setting                  | Default                                   | Format                                                        | Example |
| ------------------------ | ----------------------------------------- | ------------------------------------------------------------- | ------- |
| `EVENT_RETENTION_DAYS`   | `30`                                      | a whole number, 1 to 365: days a webhook event record is kept | `30`    |
| `CALLABLE_MAX_INSTANCES` | `10`                                      | a whole number, 1 to 999                                      | `10`    |
| `WEBHOOK_MAX_INSTANCES`  | not set: the platform's own limit applies | a whole number, 1 to 999; anything else leaves it unset       | `20`    |

With `ENABLE_SCHEDULED_BACKFILL` on, keep `EVENT_RETENTION_DAYS` at 30 or more. A webhook event record lasts that many days from receipt, and Stripe lists an undelivered event for 30 days, so a shorter record lets the scheduled run handle the same event again; the run's `applied` count then includes it.

`AUTOMATIC_TAX` and `ALLOW_PROMOTION_CODES` turn on the same Checkout option for every price in both lists, and only the checkout function reads them: unset, they are `off`; any other value makes the checkout function answer `misconfigured`, and the portal is not affected.

A wrong value of `ENABLE_CONFIRM_CHECKOUT`, `ENABLE_SCHEDULED_BACKFILL` or `WEBHOOK_MAX_INSTANCES` (for example `true` or `yes` for a switch, which reads as off, or `abc` for the cap, which reads as unset) never stops a deploy, but the function entry writes one warning, `unknown_setting_value`, that names the setting and never its value. Look for it in the logs after a deploy.

The three page lists (`CHECKOUT_SUCCESS_URLS`, `CHECKOUT_CANCEL_URLS` and `PORTAL_RETURN_URLS`) are all required, and so is at least one price: if any of them is empty, both callable functions answer `misconfigured`.

Secrets (`STRIPE_API_KEY`, `STRIPE_WEBHOOK_SECRET`, `ERASED_MARK_KEY`) are in [the setup guide](function-kit-setup.md#secrets-of-a-deployed-instance), not here.

## App Check and the cap on instances

**Turn App Check on before going live.** The [setup guide](function-kit-setup.md#app-check-and-the-cap-on-instances) says how, what stays exposed while it is off, and what the cap does not do. Any other value of either setting makes both callable functions answer `misconfigured`; the webhook reads neither.

## Wrong or missing settings

A function with a missing or wrong setting answers the fixed error `misconfigured` and does nothing else. The caller is not told which setting: the webhook answers 500 `{"error":"misconfigured"}` and a callable function fails with `failed-precondition`, with no details. The name of the setting, never its value, is in the log of the function.

Each function checks only the settings it uses. The webhook reads the API key, the signing secret, the erasure key and `EVENT_RETENTION_DAYS`, so a wrong price list or page address stops checkout and the portal but not Stripe's deliveries.

## Firestore rules

The kit never deploys rules. Merge [the rules](../firestore.rules) into the rules file of the project: a rules deploy replaces the rules of the project with that file ([manage rules](https://firebase.google.com/docs/rules/manage-deploy)). They let a signed-in user read their own payment, invoice, subscription and customer records, close every other collection and close writes to every client.

**Your own rules add to these.** Firestore grants a request when any rule allows it, and `if false` in the kit's entries does not override a rule in your file. Before you merge, search your rules for `{document=**}` and for any `allow` not tied to a named collection, and narrow it: a wide allow lets a signed-in client read `stripeCustomers` or write a `stripeSubscriptions` document. See [rules structure](https://firebase.google.com/docs/firestore/security/rules-structure).

The function kit sets no custom claim, so an app gates a client on the records it can read, its own `stripeSubscriptions` documents, or on a check of your own server. The kit's `stripeEntitlements/{uid}` documents are closed to clients by these rules. To let a user read only their own, add this to the rules of the project. It is opt-in, and the shipped file stays closed. A user who can read the document sees every field, including the active feature keys, the Stripe customer id and the kit's own bookkeeping fields:

```
match /stripeEntitlements/{uid} {
  allow read: if request.auth != null && request.auth.uid == uid;
  allow write: if false;
}
```

See [what to gate on](installation-guide.md#what-to-gate-on).

## Time-to-live for event records

Event records carry `expiresAt`. Without a time-to-live policy on that field they are kept for ever. Create it once for each project ([time-to-live](https://firebase.google.com/docs/firestore/ttl)):

```sh
gcloud firestore fields ttls update expiresAt --collection-group=stripeEvents --enable-ttl --database='(default)' --project=PROJECT_ID
```

## Erasing a user

The function kit has no erasure function and no user-deleted trigger. Erasing a user in your app does not cancel their subscriptions here: they keep billing. Cancel them in your app before or during erasure, or add a function of your own with the library's `createUserErasure`, which cancels them by default (this cannot be undone). The library's erasure page explains it. Give that function `erased: createFirestoreErasedStore(db, { key })` with the value of the kit's `ERASED_MARK_KEY` secret and the default collection: the webhook then writes nothing for a user it marks. With another key or collection, or with `erased: false`, events can write the user's records again. The callable functions do not read the marks, so a sign-in token from before the erasure can still start a checkout until it expires.

## Refunds and disputes

**Refunds and disputes do not change access.** The kit writes the refund and dispute fields on the payment or invoice record (`refunded`, `amountRefunded`, `fullyRefunded`, `disputed` and the dispute status). It changes no access: payment status, subscription records and entitlements follow only what Stripe reports. Your app must remove access itself, using these fields, when a refund or dispute should end a purchase. Stripe's [refunds](https://docs.stripe.com/refunds) reference describes the refund and dispute events; it does not say how an app should treat access.

## Missed events

The kit's backfill is off unless `ENABLE_SCHEDULED_BACKFILL` is `on`, which deploys the scheduled function `recoverMissedEvents`. A webhook delivery that fails is retried by Stripe for up to three days in live mode, and three times over a few hours in a sandbox ([webhooks](https://docs.stripe.com/webhooks)). After Stripe's last retry the webhook does not recover the event, so an outage longer than that leaves events missed unless a scheduled run recovers them. Stripe still lists the event as undelivered for 30 days ([undelivered events](https://docs.stripe.com/webhooks/process-undelivered-events)), so a scheduled run can recover it: the setting above, or a function of your own.

The backfill keeps its place in one Firestore document, together with the mode (test or live) of the key that wrote it. A run with a key of the other mode ignores that place and makes a full pass, because the events of the two modes are separate lists ([test mode](https://docs.stripe.com/test-mode)).

The example in `examples/scheduled-backfill/index.ts` (in the repository, not in the package) is one to copy. Its function `recoverMissedEvents` runs every six hours through the same handlers as the webhook, and logs how many events it listed, applied and failed. Keep its handler list the same as the webhook's, give it the same secrets, and check the `failed` count after an outage. The steps and the limits are in "Recover missed events" in [operations.md](operations.md).

## Logs

The kit logs fixed codes and the Stripe event id and type, and the subscription id on subscription lines. It never logs a key, a secret, a signature, a request body or personal data. Those ids identify Stripe objects, so keep the function logs access-controlled.

## Function names

A kit instance deploys its functions with the prefix `kit-<instance>-`. For an instance named `stripe` they are `kit-stripe-stripeWebhook`, `kit-stripe-createCheckoutSession` and `kit-stripe-createPortalSession` ([deploying a kit](https://firebase.google.com/docs/extensions/migration-best-practices)). Use these names:

- Register the address of `kit-<instance>-stripeWebhook` as the webhook endpoint in Stripe, and enable the event types listed under [Events to enable](installation-guide.md#3-the-webhook-endpoint) for the parts you use. On the emulator it is `http://127.0.0.1:5001/<project id>/<region>/kit-<instance>-stripeWebhook`.
- A client calls the two callable functions by the same prefixed names, for example `httpsCallable(functions, 'kit-stripe-createCheckoutSession')`.
- `firebase functions:list` lists them, and `firebase deploy --only functions:<instance>` deploys one instance.

## Updating

Read the changelog of the new version first.

- A kit installed by name: in `function-kits/<kit>/source` run `npm outdated` to see the newer version, `npm install <package>@next --save` to take the newest release on the next tag (or `npm install <package>@<version> --save` for a set version; `npm update <package>@latest` is refused by npm with `EUPDATEARGS`), then deploy the instance again with `firebase deploy --only functions:<instance>` ([updating a kit](https://firebase.google.com/docs/extensions/migration-best-practices)).
- A kit installed from a folder that `npm run kit:bundle` wrote: write a new folder with the new version of the repository, install it as above and deploy the instance again.

The settings of the instance stay in its config folder.

## Uninstalling

`firebase functions:kits:uninstall --instance <instance>` removes one instance: the functions it deployed and its config folder. `firebase functions:kits:uninstall --kit <kit>` removes the kit with all its instances and takes its source folder off the disk ([uninstalling a kit](https://firebase.google.com/docs/extensions/migration-best-practices)).

What stays, and what to remove by hand if you want it gone:

- the Firestore collections the kit wrote and the rules entries you merged;
- the secrets of the instance. Remove only its own, after the uninstall:

  ```sh
  firebase functions:secrets:destroy kit-<instance>-STRIPE_API_KEY
  firebase functions:secrets:destroy kit-<instance>-STRIPE_WEBHOOK_SECRET
  firebase functions:secrets:destroy kit-<instance>-ERASED_MARK_KEY
  ```

  Each command destroys the latest version of the secret. When that leaves no enabled version and the Firebase CLI manages the secret, it deletes the secret too. Look in Secret Manager afterwards, and delete there a secret that is still listed, with all its versions. A secret without the `kit-<instance>-` prefix, such as a `STRIPE_WEBHOOK_SECRET` of your own, is not the instance's unless you [bound it](function-kit-setup.md#choose-the-names-or-deploy-without-prompts): destroy a name you bound only if nothing else uses it;

- the time-to-live policy on `stripeEvents`, and the webhook endpoint in the Stripe Dashboard;
- the customers, sessions and subscriptions in Stripe.

The [uninstall notes](operations.md#uninstall-and-clean-up) of the library give the commands and the list of collections.

## Development

Run its tests from the repository root with `npm test`. `npm run build` writes the functions to `dist/main.js` and the library to `dist/index.js`, and `npm run kit:check`, which `npm run pack:install` runs, then checks what the package would contain and loads its functions from the packed files. `npm run kit:bundle` writes a folder that installs the package from this repository's build.
