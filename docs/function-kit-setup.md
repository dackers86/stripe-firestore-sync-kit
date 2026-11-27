# Function kit setup

This page sets up the function kit in a Firebase project: the three functions, their settings and secrets, and the rules. Use Stripe test mode first.

## What is proven and what is not

The steps below were run locally: an empty folder outside the repository, the Firebase emulators with a demo project, made-up values, nobody signed in, nothing deployed and no Stripe call. The run showed:

- The emulator loads `createCheckoutSession`, `createPortalSession` and `stripeWebhook` from a hand-written entry in `firebase.json`.
- A signed `credit_note.created` event is answered 200 `skipped`.
- An event with a wrong signature is answered 400 `no_match`.
- Both callable functions refuse a caller who is not signed in, with `unauthenticated`, before they read any setting.
- With a secret named `kit-stripe-STRIPE_API_KEY`, the emulator found no value, and the webhook answered 500 `misconfigured`; the setting is `STRIPE_API_KEY`. The secret file must use the plain names (`STRIPE_API_KEY`, `STRIPE_WEBHOOK_SECRET`). `ERASED_MARK_KEY`, added since, was not part of that run.

Not proven:

- The install command `firebase functions:kits:install`. It stops with `Failed to authenticate` unless someone is signed in, so it has not been run.
- A plain install of the packed kit. The kit depends on the library through `file:..`, which resolves only inside this repository. Step 2 repoints it; that way of installing was used on the emulators with made-up keys, not in a deploy.
- A deploy, a signed-in user, checkout or the portal with a Stripe key, refunds and disputes.
- The check of a real App Check token, and the cap on instances: the emulator does not verify tokens and does not apply the cap.

## Install

The kit is not installable from a registry yet. Install it with a local file dependency and `--no-audit --no-fund`, and do not look up any package name in a registry.

1. In this repository, run `npm ci && npm run build && npm pack` for the library, and `npm pack` inside `function-kit/`.
2. In an empty folder, unpack the kit's tarball into `function-kits/stripe/source`, copy the library's tarball into that folder, and install there:

   ```sh
   npm pkg set dependencies.stripe-firestore-sync-kit=file:./stripe-firestore-sync-kit-0.0.1.tgz
   printf 'audit=false\nfund=false\n' > .npmrc
   npm install --no-audit --no-fund
   ```

   Keep the `.npmrc`: a later plain `npm install` there would otherwise send an audit request.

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
ENFORCE_APP_CHECK=off
CALLABLE_MAX_INSTANCES=10
```

5. Write the secrets in `function-kits/stripe/source/.secret.local` with the plain names. Use a test-mode key (`sk_test_`) and the signing secret of a test endpoint (`whsec_`). `ERASED_MARK_KEY` is a random secret of at least 16 characters that you make up: it names the marks of erased users. Never commit this file.

```text
STRIPE_API_KEY=sk_test_REPLACE_ME
STRIPE_WEBHOOK_SECRET=whsec_REPLACE_ME
ERASED_MARK_KEY=REPLACE_ME_with_a_random_value
```

6. Merge the kit's `rules/firestore.rules` into the project's own rules file. A rules deploy replaces what is there, so do not copy over another file.
7. Start the emulators: `firebase emulators:start --only functions,firestore --project demo-<name>`. Wait for `All emulators ready`.
8. Check the webhook with a test event signed with the signing secret, using the scheme in [Stripe's webhook documentation](https://docs.stripe.com/webhooks#verify-manually): a `credit_note.created` event should be answered 200 `skipped`, and a wrong signature 400. Check the callables: a call without sign-in is refused with `unauthenticated`.

Settings and secrets are read when a request arrives. A missing or wrong value makes the function answer `misconfigured` without saying which setting. Look in the log of the function: its `misconfigured` entry names the setting, never its value.

## App Check and the cap on instances

`ENFORCE_APP_CHECK` is `off` by default. **Turn it on before going live.**

While it is off, anyone who can sign in to your app's Firebase project can call `createCheckoutSession` and `createPortalSession` from any program, not only from your app, as often as they like. Calls can create customers and sessions in your Stripe account. How exposed that is depends on who can sign up: with open or anonymous sign-up, anyone can.

To turn it on:

1. Set up [App Check](https://firebase.google.com/docs/app-check) in your app and release that version, so that its calls carry a token. Calls from versions without it will be refused.
2. Check that your users' calls arrive with valid tokens ([monitor requests](https://firebase.google.com/docs/app-check/monitor-functions-metrics)).
3. Set `ENFORCE_APP_CHECK=on` in the instance's settings and deploy the functions again.

With it on, both callable functions answer `unauthenticated` to a call whose token is missing or not verified ([App Check for Cloud Functions](https://firebase.google.com/docs/app-check/cloud-functions)). The kit reads the setting on each call; only `on` turns it on.

`CALLABLE_MAX_INSTANCES` caps the instances of each of the two callable functions, 10 by default. When a function is at its cap, new requests wait and can then be refused with `429` ([manage functions](https://firebase.google.com/docs/functions/manage-functions)), so raise it if real users meet that. The cap is not a limit on calls: one instance serves many requests, and one user can use all of it.

Neither setting limits calls per user, with App Check on or off. Both leave the webhook as it is: it can be called by anyone, accepts only events signed with the signing secret, and has no cap from the kit.

Any other value of either setting makes both callable functions answer `misconfigured`.

## Required, and what the kit does not do

- Test and live use separate Firebase projects. This is required practice: stored records do not say which mode they came from, so one project must never receive both. The kit does not enforce it.
- The kit has no rate limiting. It has no App Check until `ENFORCE_APP_CHECK` is `on`.
- Refunds and disputes do not change entitlements. The kit writes the refund and dispute fields on the payment or invoice record. An entitlement changes only when Stripe sends `entitlements.active_entitlement_summary.updated`, or when the customer is deleted (`customer.deleted`), which empties its stored features.
