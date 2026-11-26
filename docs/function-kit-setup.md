# Function kit setup

This page sets up the function kit in a Firebase project: the three functions, their settings and secrets, and the rules. Use Stripe test mode first.

## What is proven and what is not

The steps below were run locally: an empty folder outside the repository, the Firebase emulators with a demo project, made-up values, nobody signed in, nothing deployed and no Stripe call. The run showed:

- The emulator loads `createCheckoutSession`, `createPortalSession` and `stripeWebhook` from a hand-written entry in `firebase.json`.
- A signed `credit_note.created` event is answered 200 `skipped`.
- An event with a wrong signature is answered 400 `no_match`.
- Both callable functions refuse a caller who is not signed in, with `unauthenticated`, before they read any setting.
- With a secret named `kit-stripe-STRIPE_API_KEY`, the emulator found no value, and the webhook answered 500 `misconfigured`; the setting is `STRIPE_API_KEY`. The secret file must use the plain names (`STRIPE_API_KEY`, `STRIPE_WEBHOOK_SECRET`).

Not proven:

- The install command `firebase functions:kits:install`. It stops with `Failed to authenticate` unless someone is signed in, so it has not been run.
- `npm install` of the packed kit. The kit depends on the library through `file:..`, which resolves only inside this repository, so a clean install is not covered.
- A deploy, a signed-in user, checkout or the portal with a Stripe key, refunds and disputes.

## Install

The kit is not installable from a registry yet. Install it with a local file dependency and `--no-audit --no-fund`, and do not look up any package name in a registry.

1. In this repository, run `npm ci && npm run build && npm pack` for the library, and `npm pack` inside `function-kit/`.
2. In an empty folder, unpack the kit's tarball into `function-kits/stripe/source`. Its dependencies must be available to that folder: the proof linked them from this repository's `node_modules`, and a project that installs them is not covered.
3. Write `firebase.json` with the kit entry. The shape comes from the Firebase CLI version this repository pins (15.37.0):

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

4. Write the text settings in `function-kits/stripe/config-stripe/.env.local`. The emulator writes any missing defaults into the same file:

```text
SUBSCRIPTION_PRICE_IDS=price_REPLACE_ME
PAYMENT_PRICE_IDS=
CHECKOUT_SUCCESS_URLS=http://localhost:3000/done
CHECKOUT_CANCEL_URLS=http://localhost:3000/cancel
PORTAL_RETURN_URLS=http://localhost:3000/account
```

5. Write the secrets in `function-kits/stripe/source/.secret.local` with the plain names. Use a test-mode key (`sk_test_`) and the signing secret of a test endpoint (`whsec_`). Never commit this file.

```text
STRIPE_API_KEY=sk_test_REPLACE_ME
STRIPE_WEBHOOK_SECRET=whsec_REPLACE_ME
```

6. Merge the kit's `rules/firestore.rules` into the project's own rules file. A rules deploy replaces what is there, so do not copy over another file.
7. Start the emulators: `firebase emulators:start --only functions,firestore --project demo-<name>`. Wait for `All emulators ready`.
8. Check the webhook with a test event signed with the signing secret, using the scheme in [Stripe's webhook documentation](https://docs.stripe.com/webhooks#verify-manually): a `credit_note.created` event should be answered 200 `skipped`, and a wrong signature 400. Check the callables: a call without sign-in is refused with `unauthenticated`.

Settings and secrets are read when a request arrives. A missing or wrong value makes the function answer `misconfigured` without saying which setting. Look in the log of the function: its `misconfigured` entry names the setting, never its value.

## Required, and what the kit does not do

- Test and live use separate Firebase projects. This is required practice: stored records do not say which mode they came from, so one project must never receive both. The kit does not enforce it.
- The kit has no rate limiting and no App Check.
- Refunds and disputes do not change entitlements. The kit writes the refund and dispute fields on the payment or invoice record. An entitlement changes only when Stripe sends `entitlements.active_entitlement_summary.updated`, or when the customer is deleted (`customer.deleted`), which empties its stored features.
