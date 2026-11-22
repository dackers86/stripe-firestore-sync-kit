# Mobile payment sheet

The payment sheet function (`createPaymentSheet`) gives a native mobile app what the platform payment sheet needs from a server: a payment intent client secret, an ephemeral key secret and the Stripe customer id. Everything is created on the server, in Stripe test mode only. It is for one-off payments. A price sold in subscription mode is refused with `price_not_supported`.

## Set it up

```ts
import {
  createMemoryCustomerStore, // in a real project use createFirestoreCustomerStore
  createPaymentSheet,
  createPaymentSheetStripeClient,
} from 'stripe-firestore-sync-kit';

const paymentSheet = createPaymentSheet({
  stripe: createPaymentSheetStripeClient(process.env.STRIPE_TEST_SECRET_KEY),
  store: createMemoryCustomerStore(),
  prices: { price_123: 'payment' }, // the price allowlist, as for Checkout
  quantities: { price_123: 1 }, // optional: chosen by the server
});
```

The same `prices` map can be shared with the Checkout config. Only entries sold in `payment` mode can be paid with the payment sheet.

## Call it from your own server function

The function reads the user id only from the platform's verified sign-in, never from the request data. In a Firebase callable function that is the auth context:

```ts
export const preparePaymentSheet = onCall(async (request) => {
  const result = await paymentSheet({
    uid: request.auth?.uid,
    priceId: request.data?.priceId,
  });
  if (!result.ok) throw new HttpsError('failed-precondition', result.code);
  return {
    clientSecret: result.clientSecret,
    ephemeralKeySecret: result.ephemeralKeySecret,
    customerId: result.customerId,
  };
});
```

## Use the answer in the mobile app

The app calls your function with a price id and passes the three values to the payment sheet. The shapes below follow Stripe's payment sheet guide for each platform; check them against the SDK version you use.

```kotlin
// Android: payment sheet configured with the customer and its ephemeral key.
val customer = PaymentSheet.CustomerConfiguration(id = customerId, ephemeralKeySecret = ephemeralKeySecret)
paymentSheet.presentWithPaymentIntent(
  clientSecret,
  PaymentSheet.Configuration(merchantDisplayName = "Your app", customer = customer),
)
```

```swift
// iOS
var configuration = PaymentSheet.Configuration()
configuration.customer = .init(id: customerId, ephemeralKeySecret: ephemeralKeySecret)
let sheet = PaymentSheet(paymentIntentClientSecret: clientSecret, configuration: configuration)
```

## What the caller can and cannot choose

- The request carries a price id. An amount, a currency, a customer or a quantity in the request is ignored.
- The amount and the currency come from the Stripe price (a fixed amount, one-off, active, test mode), and the quantity from the `quantities` config, so the amount is the price times that quantity.
- The customer is the one mapped to the signed-in user in the customer store, created through the same idempotent step as Checkout when there is none. A user never gets another user's customer.
- The function answers `clientSecret`, `ephemeralKeySecret` and `customerId`, and nothing else. A refusal is one of these codes: `unauthenticated`, `invalid_request`, `price_not_allowed`, `price_not_supported`, `upstream_error`, `live_mode_refused`.
- No card data is handled or stored. A live key, a restricted key, a live-mode price, key or payment intent is refused.
- Each call creates a new payment intent. Call it once per payment attempt. The function does no rate limiting: apply it in the caller, for example per user.

## The Stripe API version of the ephemeral key

The function creates the ephemeral key with the Stripe API version the kit pins for all its requests (`STRIPE_API_VERSION`, `2026-11-18.endive`). This is the version Stripe's own example for creating an ephemeral key shows in its `Stripe-Version` header.

What is not known: the Stripe pages this was written from do not say how the version of an ephemeral key has to relate to the version the mobile SDK uses. If your mobile SDK refuses the key, check the SDK's reference for the API version it expects, and open an issue.

Stripe's current payment sheet guide uses a customer session instead of an ephemeral key for the customer. This function follows the ephemeral key flow that was asked for, and does not create customer sessions.

## Checked

- Unit tests with a fake Stripe client cover the allowlist, the sign-in check, every refusal code, the amount rules and that no secret reaches a log or an answer.
- An integration test (`test/integration/payment-sheet.test.ts`, run by `npm run test:integration` with a test key in `STRIPE_TEST_SECRET_KEY`) creates the customer, the ephemeral key and the payment intent against the Stripe test API, checks the shape of the answer and what Stripe holds for the intent (never a secret value), then cancels the intent and deletes the customer. It archives the product and price it made.
- Not checked: a real mobile client.
