# Mobile payment sheet

**App store rules.** Whether your app may sell a digital item or a subscription through a payment sheet depends on the app store and the country. Read [Stripe's guide to digital goods in apps](https://docs.stripe.com/mobile/digital-goods) first. This page gives no legal advice.

The payment sheet function (`createPaymentSheet`) gives a native mobile app what the platform payment sheet needs from a server: a payment intent client secret, an ephemeral key secret and the Stripe customer id. Everything is created on the server, in the mode of the Stripe key: a test-mode key (`sk_test_` or `rk_test_`) makes test objects, and a live key takes real money. It is for one-off payments. A price sold in subscription mode is refused with `price_not_supported`.

## Set it up

```ts
import {
  createMemoryCustomerStore, // in a real project use createFirestoreCustomerStore
  createPaymentSheet,
  createPaymentSheetStripeClient,
} from '@dacks_developer/stripe-firestore-sync-kit/lib';

const paymentSheet = createPaymentSheet({
  stripe: createPaymentSheetStripeClient(process.env.STRIPE_TEST_SECRET_KEY),
  store: createMemoryCustomerStore(),
  erased, // the store of erased users, as in the erasure page: it refuses an erased user's old sign-in token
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
- The amount and the currency come from the Stripe price (a fixed amount, one-off, active, test mode, without `transform_quantity`), and the quantity from the `quantities` config, so the amount is the price times that quantity. A price with `transform_quantity`, such as a price per pack, is refused with `price_not_supported`; sell it with Checkout. If you pass your own Stripe client, include `transform_quantity` in the price it returns, or the function cannot refuse it.
- The customer is the one mapped to the signed-in user in the customer store, created through the same idempotent step as Checkout when there is none. A user never gets another user's customer.
- The same user and price twice, such as a double tap: two calls inside the same ten-minute window of the clock, for the same price and amount, make one payment intent and answer the same client secret while it can still be paid. Stripe answers a repeated key with the first response, even after the intent is paid or canceled ([idempotent requests](https://docs.stripe.com/api/idempotent_requests)), so the function reads the intent again, and for one that is `succeeded` or `canceled` it makes a new one: a second purchase of the same item inside the window is a new payment. An intent that is `processing` can still end in a payment, so the function makes no second one and answers `payment_pending`; the app should wait and not report a failed purchase. This needs `paymentIntents.retrieve` on the client; without it the old intent is answered. After ten finished intents for the same user, price and amount in one window, the call answers `upstream_error` until the next window. The payment intent is created with an idempotency key made from a hash of the user, the price, the customer, the amount, the currency and the window, so nothing identifying is sent. A double tap that falls across a window boundary can make a second payment intent; an unconfirmed payment intent charges nothing.
- The function answers `clientSecret`, `ephemeralKeySecret` and `customerId`, and nothing else. A refusal is one of these codes: `unauthenticated`, `invalid_request`, `price_not_allowed`, `price_not_supported`, `payment_pending`, `user_erased`, `upstream_error`, `upstream_rejected`, `live_mode_refused`, `mode_mismatch`. Pass `erased` to refuse a user whose records were erased (see [user-erasure.md](user-erasure.md#a-sign-in-token-from-before-the-erasure)).
- No card data is handled or stored. A price or payment intent whose mode differs from the key's mode is refused: `live_mode_refused` when the key is in test mode, `mode_mismatch` when it is in live mode.
- A call creates a new payment intent, except a repeat for the same user, price and amount inside the ten-minute window (see above), which gets the same one. Call it once per payment attempt. The function does no rate limiting: apply it in the caller, for example per user. An earlier unpaid payment intent for the same user and price is not cancelled when a later one is made: it stays payable at the amount it was made with, so check its status in the Stripe Dashboard if you change or retire a price.

## Not in the sheets

The sheets do not do these. Use Checkout where it offers them, or add them in your own code.

- **Tax.** The one-off sheet does not calculate tax, and the subscription sheet does so only when you set `automaticTax: true` (see below), so a price that your Checkout sessions tax is sold without tax in the app unless you do. A one-off payment needs Stripe's tax calculation before its payment intent is made ([tax on a payment intent](https://docs.stripe.com/tax/payment-intent)), which this kit does not make, so one-off sheet payments stay unsupported for tax.
- **Promotion codes.** A sheet cannot take a promotion code.

## The Stripe API version of the ephemeral key

The function creates the ephemeral key with the Stripe API version the kit pins for all its requests (`STRIPE_API_VERSION`, `2026-12-16.endive`). This is the version Stripe's own example for creating an ephemeral key shows in its `Stripe-Version` header.

What is not known: the Stripe pages this was written from do not say how the version of an ephemeral key has to relate to the version the mobile SDK uses. If your mobile SDK refuses the key, check the SDK's reference for the API version it expects, and open an issue.

Stripe's current payment sheet guide uses a customer session instead of an ephemeral key for the customer. This function follows the ephemeral key flow that was asked for, and does not create customer sessions.

## Subscriptions

For a recurring price, use the subscription sheet function (`createSubscriptionSheet`) instead. It follows Stripe's guide for subscriptions with the payment sheet: the server creates the subscription with `payment_behavior` set to `default_incomplete`, so it stays `incomplete` until the first payment succeeds, and returns the client secret of the first invoice's payment intent, read from the invoice's `confirmation_secret`. The payment method is saved on the subscription (`save_default_payment_method` `on_subscription`).

```ts
import {
  createFirestoreTrialStore,
  createSubscriptionSheet,
  createSubscriptionSheetStripeClient,
} from '@dacks_developer/stripe-firestore-sync-kit/lib';

const subscriptionSheet = createSubscriptionSheet({
  stripe: createSubscriptionSheetStripeClient(process.env.STRIPE_TEST_SECRET_KEY),
  store: customerStore, // the same customer store as Checkout and the payment sheet
  erased, // the same erased-user store as Checkout
  prices: { price_456: 'subscription' }, // the same allowlist; only subscription-mode entries are used here
  quantities: { price_456: 1 }, // optional
  trialDays: { price_456: 14 }, // optional: a trial from 1 to 730 days, given once per user and price
  trials: createFirestoreTrialStore(db), // required with trialDays: the same store and rule as Checkout
  automaticTax: true, // optional, off by default: Stripe calculates tax on each subscription
});
```

Call it from your own server function exactly as shown above for the payment sheet. It answers `clientSecret`, `intentType`, `ephemeralKeySecret` and `customerId`, and nothing else.

- **`intentType`.** `payment` when the first invoice has an amount to pay: the client secret is a payment intent secret, used as in the example above. `setup` when the user gets a trial: the first invoice is free, Stripe starts the subscription as `trialing` and gives a setup intent, and the client secret is that setup intent's secret. The app passes it to the platform's setup intent entry point of the payment sheet (the call differs from the payment intent one; check the SDK reference, which was not checked here).
- **No access is granted here.** The function writes no entitlement, claim or subscription document. The subscription sync does that when Stripe reports the subscription active (or trialing), as it does for a Checkout subscription.
- **Beside Checkout.** Before and after it makes or reuses a subscription, the function expires an open Checkout session of the price, and of every other price of its `priceGroups` group; one that was paid, or is processing, answers `already_subscribed`, and a list or expiry that fails answers `upstream_error` with no secret. The Stripe client needs `checkout.sessions.list`, `expire` and `update`. While the sheet's subscription is unpaid, Checkout for that price answers `payment_pending` for up to 23 hours, the time Stripe takes to expire an incomplete subscription ([subscription statuses](https://docs.stripe.com/billing/subscriptions/overview)). In the app, offer the sheet again. A website has no sheet, so it should tell the user that a purchase of this plan is still being processed and ask them to try again later, instead of offering the plan again.
- **Another price of the group.** A buyer who closes the sheet for one price of a `priceGroups` group is answered `payment_pending` for another price of it until Stripe expires the unpaid subscription, up to 23 hours. Set `endUnpaidForAnotherPrice: true` (off by default) to have the call end that subscription instead, by [voiding its first invoice](https://docs.stripe.com/invoicing/overview#void), and then make one for the price asked for. `cancelAbandonedAfterMinutes` is a Checkout option and separate from this one: when Checkout is asked for that price, it cancels a waiting sheet subscription of that price once it is the age you set, with no second price needed. The [installation guide](installation-guide.md) has the choice between the two options.
  - It asks only for an `incomplete` subscription of this user's own customer whose prices are all other prices of the group. The payment is read again first, and only one still waiting for a payment method is ended. A payment that is processing, paid, or waiting for the buyer to act is left, and the call answers `payment_pending`.
  - A paid, active, past due, unpaid, paused or trialing subscription is never ended: the call answers `already_subscribed`.
  - If ending fails, the call answers `payment_pending`. A subscription that is still waiting is never joined by a second one that can be paid.
  - A sheet still open for the ended subscription can no longer pay: it shows an error and nothing is charged. A buyer who confirms in that sheet in the instant between the read and the void can lose that attempt the same way.
  - The old subscription stays ended if the call is then refused for another reason, such as `tax_location_invalid`.
  - A client you build yourself needs `subscriptions.cancelUnpaid`, which must reject once the payment has been started. It needs `subscriptions.cancelTrial` for a trial subscription made in an overlap to be ended; it must reject once anything has been started on the trial's setup.
- **The same user and price twice.** The function does not make a second subscription while one is waiting. A subscription of that user and price that is `incomplete`, or `trialing` with its setup intent still waiting for the user (Stripe keeps the intent on the subscription after the payment method is set, with status `succeeded`, so only its status tells), is reused, and the call returns a client secret read from it. A user who holds the subscription (`active`, `trialing` with the payment method set, `past_due`, `unpaid` or `paused`) is refused with `already_subscribed`. A canceled or expired subscription does not count. Two calls for the same user and price within ten minutes, before the customer has any subscription to the price, also share an idempotency key, so a double tap makes one subscription (the key changes once a subscription exists, so a new subscription after a cancel is never a replay of the old one).
  - **A double tap on a trial price.** Both calls try to claim the trial. The one that wins creates the subscription. The other, with its claim refused and no subscription of the user yet, looks again up to four times, 0.4 seconds apart, and answers with the first call's subscription, so both taps get the same client secret and no tap fails. If nothing shows up in that time (the trial was claimed by a Checkout session that was never finished, so no subscription is being made), it makes a subscription without the trial, under its own idempotency key.
  - **Limits.** A double tap that falls exactly across a ten-minute boundary of the clock, or a first call that takes longer than the 1.6 seconds the second one waits, can make a second incomplete subscription without a trial. Nothing is charged twice by this: neither is active until the user pays, and once one is paid the other call is refused with `already_subscribed`. When two such calls overlap, a call that sees the other's subscription ends the unpaid one it made and answers `payment_pending`, so the next try makes or reuses one; a subscription whose payment has started is not ended. The same holds when one of the two has a trial: the second call ends its own, and the next try reuses the trial subscription (if the user has already set up its payment method, the second call answers `already_subscribed`). If the second call had already handed out its sheet, the trial call ends the trial subscription it made and gives the trial back; that needs `subscriptions.cancelTrial`.
- **Trials.** The trial length comes from `trialDays` in the config, never from the request. The trial is claimed in the trial store before the subscription is created and that claim is released when Stripe rejects the create call. After a timeout or a server error Stripe may have made the subscription, so the claim is kept, and if none was made the user is not offered the trial again. So a user has the trial of a price once; a later subscription of that user to the same price has none. A reused subscription does not claim the trial again.
  - **A sheet the user closes.** The trial starts when the subscription is created, which is before the user adds a card. A user who closes the sheet still has a `trialing` subscription, so your access rules treat them as trialing until the trial ends, and their one trial of the price is used. The subscription is created with `trial_settings.end_behavior.missing_payment_method` set to `cancel`, so if no payment method is there when the trial ends, Stripe cancels it and bills nothing ([trials](https://docs.stripe.com/billing/subscriptions/trials)). Subscriptions created by an earlier version do not have this setting. If you pass your own Stripe client, pass `trial_settings` on to Stripe.
- **Refusals.** The codes of the payment sheet and `already_subscribed`: `unauthenticated`, `invalid_request`, `price_not_allowed`, `price_not_supported` (a price sold in payment mode, a one-off, archived or metered price), `already_subscribed`, `user_erased`, `upstream_error`, `upstream_rejected`, `live_mode_refused` and `mode_mismatch`, with `automaticTax` also `tax_location_invalid`, and with `priceGroups` also `payment_pending` (a subscription to another price of the group waits for its first payment; `already_subscribed` covers one that is held or trialing; with `endUnpaidForAnotherPrice` the unpaid one is ended first where it can be). A price, subscription or key that is not in the mode of the Stripe key is refused.
- **Automatic tax.** With `automaticTax: true` each subscription is created with [automatic tax](https://docs.stripe.com/tax/subscriptions) turned on, so Stripe needs an address it can tax on the customer. A customer without one is refused with `tax_location_invalid` before anything is made, and a trial claim taken for that call is given back. Add the address to the customer first ([how](#set-the-customers-address-for-automatic-tax)), then ask again. Stripe saves that refusal under the [idempotency key](https://docs.stripe.com/api/idempotent_requests) of the create call, so with tax on the function reads the customer before it creates and puts a hash of the billing and shipping address in the key: a changed address is a new request, and a double tap with one address still shares a key. A client you build yourself must answer `address` and `shippingAddress` from `customers.retrieve`; without them the earlier refusal can come back for up to ten minutes. Only the billing and shipping address of the customer change the key. Stripe Tax also reads other location evidence, such as the billing details of the payment method and the customer's IP address ([customer locations](https://docs.stripe.com/tax/customer-locations)), so a location fixed only that way does not change the key, and a retry can get the saved refusal for up to ten minutes: set the address as described below. Tax must also be set up in your Stripe account. Off by default: with it off the create request is unchanged. A subscription that is still waiting for its first payment is reused as it was made, so a change of this setting reaches only subscriptions made afterwards. The one-off sheet has no such setting.
- **Incomplete subscriptions expire.** Stripe expires an incomplete subscription if its first invoice is not paid in time; the function does not clean them up.

### Set the customer's address for automatic tax

The kit does not set an address, so your own server function does. It writes to the customer the kit mapped to the signed-in user, and asks Stripe to check the location at once with `tax[validate_location]=immediately` ([tax on subscriptions](https://docs.stripe.com/tax/subscriptions)):

```ts
const customers = createFirestoreCustomerStore(db); // the same store as the sheet

export const setBillingAddress = onCall(async (request) => {
  const uid = request.auth?.uid; // never from the request data
  if (!uid) throw new HttpsError('unauthenticated', 'unauthenticated');
  const customerId = await customers.get(uid);
  if (!customerId) throw new HttpsError('failed-precondition', 'no_customer');
  const { line1, city, state, postal_code, country } = request.data ?? {};
  await stripe.customers.update(customerId, {
    address: { line1, city, state, postal_code, country }, // check these values first
    tax: { validate_location: 'immediately' },
  });
});
```

`stripe` is your own Stripe client, made from your server's secret or restricted key. A location Stripe cannot tax makes the update fail with the error code `customer_tax_location_invalid`; ask the user to correct it. A user who never called the sheet has no customer yet: the first call makes one and answers `tax_location_invalid`, so the app can then ask for the address, call this function and call the sheet again.

## After the sheet closes

- **Return address.** On iOS, set `returnURL` on the sheet's configuration. A customer may leave the app to confirm a payment, and the address brings them back ([accept a payment in a mobile app](https://docs.stripe.com/payments/mobile/accept-payment?platform=ios)).
- **Delayed payment methods.** Some methods take time to pay, and by default the sheet does not show them. When one is used, the sheet's result `completed` does not mean the money has arrived. Unlock access from the payment record the kit stores, once that record shows the payment as paid, and not from the sheet's result.
- **What to show for each code.** Show the message for the refusal code the function returns:

| Code                                 | What the app shows                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `unauthenticated`                    | Ask the user to sign in again.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `invalid_request`                    | A general error. The app may be out of date.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `price_not_allowed`                  | The item is not for sale.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `price_not_supported`                | This price cannot be paid in the app.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `payment_pending`                    | The purchase is being processed. Wait, and do not report a failure. The one-off sheet returns it. So do Checkout while an abandoned plan holds it, and the subscription sheet while another price of its `priceGroups` group does. A user who closed the sheet of one price without paying cannot get the sheet of another price of the group until Stripe expires the first subscription, up to 23 hours; the app should offer the price the user chose first again, which reuses that subscription, and say that another price can be chosen later. Two sheets opened at once for two prices usually leave nothing behind, so the next try works; that covers a trial subscription that was made and not handed out, whose trial is given back. If Stripe refuses to end it, an unpaid one expires as before and a trial one stays until its trial ends. |
| `already_subscribed`                 | The user already has this plan (subscription sheet only).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `user_erased`                        | The account is closed. Nothing is bought.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `tax_location_invalid`               | Ask the user for a valid address, then try again (only with `automaticTax`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `upstream_error`                     | Try again later.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `upstream_rejected`                  | Try again later, or contact support.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `live_mode_refused`, `mode_mismatch` | A setup error for the app owner, not the buyer. Show a general error.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

## Manage the subscription from the app

Customers cancel a subscription or change their card in the customer portal. The portal function (`createPortalSession`) returns a portal address for the signed-in user, and its return address must be https: a custom app address is refused. Send the return address to a link the app opens, such as a universal link (a web address that opens the app) or a web page. See the [portal session reference](https://docs.stripe.com/api/customer_portal/sessions/create).

## Checked

- Unit tests with a fake Stripe client cover the allowlist, the sign-in check, every refusal code, the amount rules and that no secret reaches a log or an answer.
- An integration test (`test/integration/payment-sheet.test.ts` (in the repository, not in the package), run by `npm run test:integration` with a test key in `STRIPE_TEST_SECRET_KEY`) creates the customer, the ephemeral key and the payment intent against the Stripe test API, checks the shape of the answer and what Stripe holds for the intent (never a secret value), then cancels the intent and deletes the customer. It archives the product and price it made.
- Unit tests, tests of the Stripe client wrapper and tests on the Firestore emulator (customer mapping and trial record in Firestore, no entitlement written) cover the subscription sheet. An integration test (`test/integration/subscription-sheet.test.ts` (in the repository, not in the package)) runs it against the Stripe test API: an incomplete subscription for the user's own customer with the first payment's amount, the same subscription on a second call, `already_subscribed` after a test card pays, and a trial that is trialing with a setup intent, reused until the card is set and given once.
- Not checked: a real mobile client.
