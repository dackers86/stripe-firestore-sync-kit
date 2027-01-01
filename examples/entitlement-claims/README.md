# Example: a custom claim from the subscription, and how the app reads it

This folder shows two functions in Stripe test mode:

- `stripeWebhook` (HTTP): the Stripe webhook endpoint. The subscription sync stores each subscription's state, and then the claims hook sets one Firebase custom claim from all of the user's stored subscriptions.
- `readAccess` (callable): reads the claim from the caller's verified ID token. The request body is never used.

The claim is `subscription`. An entitled user holds `true`, or the plan name for a price listed in `PLANS`. A subscription counts as entitled while its Stripe status is `active` or `trialing`, the default list of the hook.

The claims hook needs the same subscription store that the sync writes to. That store is passed to both `createSubscriptionHandlers` and `createSubscriptionClaims`, so the hook reads what the sync stored.

This folder is an example in the repository. It is not part of the published package.

## What the claim does and does not do

- The hook runs only after the sync stores a state. A stale or skipped event does not change the claim.
- The hook keeps the user's other claims. A claim to add or change is refused, and nothing is written, when the result would be larger than Firebase's 1000 byte limit; the old claim stays. Removing the claim is never refused for size. A write by another process between the hook's read and its write can still drop a claim.
- A claim reaches the client when its ID token is next refreshed. After a purchase, force a refresh of the ID token before reading the claim.
- The claim is a convenience for the app's own checks. Check the data that matters on the server as well.

## Before you run it

Replace the placeholder `price_REPLACE_ME` in `PLANS` with a test-mode price id from the Stripe Dashboard, or remove the `plans` option to use `true` only.

The keys come from three Firebase secrets, and no value belongs in this folder: `STRIPE_KEY` (a test-mode secret key, starting with `sk_test_`), `STRIPE_WEBHOOK_SECRET` (the endpoint's signing secret, starting with `whsec_`) and `ERASED_MARK_KEY` (a made-up secret of at least 16 characters that names the marks of erased users; an erasure function must use the same one).

## Run it with a fake Stripe client

First install the packages with `npm ci` in the repository folder. Then:

`npm run examples:run` runs the sample runs of both examples against the Firestore emulator, with a fake Stripe client, the emulator's Auth stand-in and no Stripe account or key. It needs a Java 25 or later runtime, as the emulator tests do. The run is part of `npm run test:emulator` too.

## Run it in test mode

1. Follow [the quickstart](../../docs/quickstart.md) for the Stripe CLI and the test-mode setup.
2. Forward test events to `stripeWebhook` from the Stripe CLI, then check that the claim is set on a test user.
3. Check the setup with `npm run doctor` (see [the doctor page](../../docs/doctor.md)).
