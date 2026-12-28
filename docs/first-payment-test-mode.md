# First payment in test mode

This page takes you from a deployed kit to one payment that the kit has stored, using Stripe test mode and a test card. Use a Firebase project and a Stripe account for testing only. It assumes the [function kit setup](function-kit-setup.md) is finished and the webhook endpoint exists.

The one-line answer: sign in as a test user, start a Checkout session through the kit, pay with the test card `4242 4242 4242 4242`, then read the document the kit wrote in Firestore.

## What you need

- A deployed kit instance in a test project, with its `STRIPE_API_KEY` set to a test-mode key (it starts with `sk_test_` or `rk_test_`).
- A test-mode price in `SUBSCRIPTION_PRICE_IDS` (for a subscription) or in `PAYMENT_PRICE_IDS` (for a one-time payment). A price is in one list only.
- `CHECKOUT_SUCCESS_URLS` and `CHECKOUT_CANCEL_URLS` with the pages your app uses after payment. The kit accepts only exact matches.
- A webhook endpoint in test mode that sends the event types of [section 3 of the installation guide](installation-guide.md#3-the-webhook-endpoint) to the address of `kit-<instance>-stripeWebhook`.
- A signed-in user in your app. The checkout function reads the user id from the sign-in and never from the request.

## 1. Start a Checkout session from your app

Call the callable function from your client. Replace `<instance>` with the instance name you chose at install:

```js
import { getApp } from 'firebase/app';
import { getFunctions, httpsCallable } from 'firebase/functions';

// Replace us-central1 with the region you gave the instance, its FUNCTION_DEFAULT_REGION setting.
const createCheckoutSession = httpsCallable(
  getFunctions(getApp(), 'us-central1'),
  'kit-<instance>-createCheckoutSession',
);
const { data } = await createCheckoutSession({
  priceId: 'price_REPLACE_ME', // a test-mode price from your settings
  successUrl: 'https://REPLACE_ME.example/done', // must be in CHECKOUT_SUCCESS_URLS
  cancelUrl: 'https://REPLACE_ME.example/cancel', // must be in CHECKOUT_CANCEL_URLS
});
window.location.assign(data.url);
```

The client and the functions must use the same region: `getFunctions` takes it as its second argument, as [Firebase's reference](https://firebase.google.com/docs/reference/js/functions) describes. A wrong region is not found by the call, so check it first.

The function answers with a Checkout page address. A price that is not in the settings is refused with `failed-precondition`, and a page address that is not in the lists with `invalid-argument`.

## 2. Pay with the test card

On the Stripe Checkout page, use:

- card number `4242 4242 4242 4242`;
- any expiry date in the future;
- any three-digit security code;
- any name and postcode.

Stripe then sends your browser to the success page. Payment is complete only when the webhook has stored it, so wait a few seconds before you check Firestore. In your own app, the success page should wait for the stored document and never give access because it was opened: see [After the redirect](installation-guide.md#after-the-redirect).

## 3. Read what the kit stored

The kit writes to these collections, with the default names:

| What you paid for | Collection            | Document id                           | Field that holds the user |
| ----------------- | --------------------- | ------------------------------------- | ------------------------- |
| Subscription      | `stripeSubscriptions` | the subscription id, starting `sub_`  | `uid`                     |
| One-time payment  | `stripePayments`      | the payment intent id, starting `pi_` | `firebaseUid`             |

A subscription is written when its subscription event arrives, and a one-time payment when its payment intent event arrives. In the Firebase console, open the collection, then the document, and check that the user id matches the signed-in test user.

If the document is missing, check the webhook endpoint in the Stripe Dashboard: its delivery for the event should show `200`. A `200` that stores nothing means the event carried no user id; see the next section.

## Why `stripe trigger` does not store anything

The Stripe CLI command `stripe trigger` creates objects that the kit did not create, so they carry no `firebaseUid` in their metadata. The kit answers `200` for them and stores nothing. A payment event is skipped with the code `no_user_id`; a subscription event is skipped with `no_uid`. A new user can see a success answer and an empty database.

Use a Checkout run as in the steps above instead. `stripe trigger` is useful only to check the signature and the webhook address, not to test a sync.

## What this page does not cover

- The emulator run of the test app and the quickstart, which are in the repository and not in the package.
- Refunds, disputes and the billing portal. The [installation guide](installation-guide.md) covers them.
- Live mode. Do not start it with a live key until the test run has passed and the App Check setting is on (see [the App Check section](function-kit-setup.md#app-check-and-the-cap-on-instances)).
