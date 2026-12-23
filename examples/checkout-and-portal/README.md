# Example: checkout, the billing portal and the webhook

This folder wires three Firebase functions with the kit, in Stripe test mode:

- `createCheckout` (callable): a signed-in user asks for a Checkout link for one price on the allowlist in `index.ts`.
- `openPortal` (callable): a signed-in user who has a Stripe customer gets a link to the billing portal. The function never creates a customer.
- `stripeWebhook` (HTTP): the Stripe webhook endpoint. It verifies each event, records it once and answers repeats with 200. It runs the subscription and invoice handlers.

The user id always comes from the verified sign-in. The request can name a price and a return url, but only a price on the allowlist and a return url on the exact-match list are used.

This folder is an example in the repository. It is not part of the published package.

## Before you run it

Replace every `REPLACE_ME` value in `index.ts`:

- the price id in `PRICES`: a test-mode price id from the Stripe Dashboard (it starts with `price_`);
- the success, cancel and return urls.

The keys are read from three Firebase secrets, and no value belongs in this folder:

- `STRIPE_KEY`: a secret or restricted key (it starts with `sk_` or `rk_`). The key decides the mode: a test-mode key (`sk_test_` or `rk_test_`) makes test objects, and a live key takes real money, so start with a test-mode key.
- `STRIPE_WEBHOOK_SECRET`: the signing secret of the webhook endpoint (it starts with `whsec_`).
- `ERASED_MARK_KEY`: a made-up secret of at least 16 characters that names the marks of erased users. The checkout, portal and webhook functions and any erasure function must use the same one.

The billing portal must be configured in the Stripe Dashboard in test mode before `openPortal` can return a link.

## Run it with a fake Stripe client

First install the packages with `npm ci` in the repository folder. Then:

`npm run examples:run` runs the sample runs of both examples against the Firestore emulator, with a fake Stripe client, the emulator's Auth stand-in and no Stripe account or key. It needs a Java 25 or later runtime, as the emulator tests do. The run is part of `npm run test:emulator` too.

## Run it in test mode

1. Follow [the quickstart](../../docs/quickstart.md) for the Stripe CLI and the test-mode setup.
2. Forward test events from the Stripe CLI to the `stripeWebhook` endpoint. The CLI command is in the quickstart.
3. Check the setup with `npm run doctor` (see [the doctor page](../../docs/doctor.md)). It reports what is missing and the next step.

Use the Firebase emulators for the functions, Firestore and Auth when you do not want to use a deployed project. Keep the secret values in Firebase's local secret mechanism, not in a file in this folder.
