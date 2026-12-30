---
type: Reference
title: Checkout session
description: How the checkout function turns a signed-in user and an allowlisted price into a hosted Stripe Checkout url, what it refuses, and what is not proven yet.
status: draft
generated: { by: process:documentation, at: "2026-11-21T12:00:00Z" }
stale_after: "2027-02-19T00:00:00Z"
sources:
  - id: stripe-idempotency
    resource: https://docs.stripe.com/api/idempotent_requests
    title: Idempotent requests (Stripe API reference)
  - id: stripe-tax-checkout
    resource: https://docs.stripe.com/tax/checkout/page.md
    title: Collect taxes in Checkout (Stripe documentation)
  - id: stripe-checkout-create
    resource: https://docs.stripe.com/api/checkout/sessions/create
    title: Create a Checkout Session (Stripe API reference)
  - id: stripe-tiered-pricing
    resource: https://docs.stripe.com/subscriptions/pricing-models/tiered-pricing.md
    title: Tiered pricing (Stripe documentation)
  - id: stripe-usage-based
    resource: https://docs.stripe.com/billing/subscriptions/usage-based
    title: Usage-based billing (Stripe documentation)
  - id: stripe-free-trials
    resource: https://docs.stripe.com/payments/checkout/free-trials
    title: Configure free trials for Checkout (Stripe documentation)
  - id: stripe-success-page
    resource: https://docs.stripe.com/payments/checkout/custom-success-page
    title: Custom success page (Stripe documentation)
tags: [checkout, security]
---
# Checkout session

`createCheckoutSession` is a plain function: it takes the signed-in user's id and a price choice and returns a result. It does not depend on Firebase and is not a Cloud Function itself: an app wraps it in its own callable function. The Stripe client and the customer store are passed in as small interfaces, so the tests use fakes and need no key or network. `createEmbeddedCheckoutSession` is the same function for Checkout's embedded form: it sends `ui_mode` `embedded_page` with a `return_url` from `returnUrls` in place of the success and cancel urls, and answers the session's client secret.

## What one call does

1. The user id must be present (1 to 128 characters, no control or invisible characters, no `/`, not `.`, `..` or `__name__`: the one rule of `src/user-id.ts`, so ids that identity providers produce, such as `auth0|123`, work; `/` is refused because it is not valid in a Firestore document id, which the portal, the payment sheets, the Auth triggers, erasure and every webhook handler also use, so checkout never creates a record for an id that another part would skip). In a callable function it comes from the platform's verified auth context, never from the request data.
2. The price id must be on the allowlist in the config, or, when a synced catalogue is passed in (see [Product and price catalogue](/concepts/catalogue.md)), a price the catalogue sells. The allowlist also fixes the mode: a price is sold in `payment` or `subscription` mode, and the caller cannot change that. For a price sold from the catalogue the mode follows the price type.[^stripe-checkout-create]
3. The success and cancel urls must be exact entries of their allowlists (the first entry is the default). There is no prefix or pattern matching, so a lookalike host, a trailing slash or a query string that is not in the entry is refused. An entry may hold a query string itself, and `{CHECKOUT_SESSION_ID}` in it is replaced by Stripe with the session id; the request has to send the entry exactly as listed.[^stripe-success-page]
4. Only then does the function touch the customer store and Stripe. It looks up the Stripe customer for the user id; if there is none it creates one, with the user id in the customer metadata and an idempotency key made from a hash of the user id (Stripe advises against personal identifiers in keys), and records the mapping (the first writer wins). The mapping can be kept in Firestore: `createFirestoreCustomerStore(db)` keeps one document per user in `stripeCustomers`, keyed by a hash of the user id because a user id may hold characters that a document id cannot, with the user id, the customer id and the time recorded. Its `putIfAbsent` runs in one transaction that creates the document only when there is none, so two first checkouts for one user at the same time end with one customer, the first writer's, and both answer it. A second checkout, also from a restarted function, finds the stored customer and creates none. The mapping is for the server only: no client rule reads it (see [Security rules](/concepts/security-rules.md)). The in-memory store remains for tests and local runs, and the Firestore store is off unless it is passed in. Stripe does not save the result of a request that conflicts with one still running under the same key, so a concurrent first call can be refused although the other call worked: the function then looks the stored customer up again before it answers an error.[^stripe-idempotency] The kit trusts this mapping, not anything the caller sends.
5. It creates a hosted Checkout Session for the quantity that the config gives the price, one unless it says otherwise (see [Quantity and price types](#quantity-and-price-types)), with the user id in the session metadata and in the payment or subscription metadata, so later events carry it.[^stripe-checkout-create]
6. It returns `{ ok: true, url }` and nothing else. The url must be an https url, and a session whose mode differs from the key's mode is refused.

## Quantity and price types

The quantity of a line item is chosen by the server and never by the caller. The config `quantities` maps a price id to a whole number from 1 to 10000, and a price without an entry is sold with a quantity of one; the range is the kit's own choice, not a Stripe limit. It applies to a price on the allowlist and to a price sold from the catalogue, it is copied when the config is defined, and nothing in the request can set or change it.

| Price | Handled how |
|---|---|
| One-time, a fixed amount | Supported, payment mode. |
| Recurring, licensed, a fixed amount per unit | Supported, subscription mode, with the quantity from `quantities`. |
| Recurring, licensed, tiered (`graduated` or `volume`) | Supported with the quantity from `quantities`: Stripe applies the tiers to the quantity.[^stripe-tiered-pricing] |
| Recurring, metered (usage type `metered`) | Not supported. The kit does not report usage, and Checkout did not accept a quantity for a metered price when this was tried with a test-mode price, which is the quantity the kit always sends.[^stripe-usage-based] |

A metered price is refused in two places. `assertSupportedPrices({ stripe, prices })` checks each allowlisted price against Stripe and rejects with an `UnsupportedPriceError` whose code is `metered_price_not_supported` (also `price_not_found`, `live_price_refused` or `mode_mismatch` for a price that is not in the mode of the key, `price_inactive` for an archived price, `product_inactive` for a price whose product is archived or gone (only when the client has `products.retrieve`, as the catalogue client does), and `price_type_mismatch` for a one-time price allowlisted for `subscription` or a recurring one for `payment`), so the mistake is found when the app makes the call, and not when a customer clicks. Call it from a deploy check or a scheduled job that logs the result. Do not await it while a module loads: in Cloud Functions that runs at every cold start of every instance and costs one or two Stripe reads per allowlisted price each time, and an archived price would then fail the start of every function, the webhook included. The app has to call it: it is a separate async function, and neither `defineCheckoutConfig` nor `createCheckoutSession` calls it, because they only check the shape of the config and call nobody. Without it, a metered allowlisted price is sent to Checkout, which does not accept the quantity, and the customer gets `upstream_rejected`. A price sold from the catalogue is checked at sale time: the catalogue lookup answers `unsupported` for a metered price and the function answers `price_not_supported` before it touches the customer store or Stripe. A catalogue document written before the usage type was kept has none, and is read as not metered until the catalogue is synced again.

The catalogue keeps the billing scheme, the usage type, the tiers mode and the tiers of each price, so an application can show them: see [Product and price catalogue](/concepts/catalogue.md). It does not compute a total from the tiers.

## Tax rates

The config `taxRates` maps a price id to 1 to 10 tax rate ids (`txr_...`), which are sent as `tax_rates` on the line item of that price, in payment and in subscription mode.[^stripe-checkout-create] The ids come from the server-side configuration only. A request that carries `taxRates`, `tax_rates`, `taxRate` or `tax_rate`, whatever its value, is refused with `invalid_request` before the customer store or Stripe is touched. A price cannot have both tax rates and `automaticTax`: a test-mode run showed that Stripe refuses manual tax rates when automatic tax is on, so the config refuses the pair. The upper limit of 10 is the kit's own choice. The kit does not create or check the tax rates themselves: an id that Stripe does not accept gives `upstream_error`.

## Tax ID collection

The optional config setting `taxIdCollection` asks Checkout to collect a tax ID: `optional` sends `tax_id_collection` enabled and not required, `if_supported` sends it enabled and required when collection is supported for the billing address country.[^stripe-checkout-create] It applies to every session the function creates, comes from the configuration only, and nothing in the request can set or change it. Another value is refused when the config is defined. It is off when absent. The kit always sends an existing customer, so it also sends `customer_update` with `name` and `address` set to `auto`: Stripe's test mode refused the session without them for a customer with no address. Checkout may therefore change the name and address stored on the customer.
## Options per price

The config `options` maps a price id to options for that price's sessions: `automaticTax` (sent as `automatic_tax` enabled), `allowPromotionCodes` (sent as `allow_promotion_codes`), `trialWithoutCard` (`cancel` or `pause`, with `trialDays`: sends `payment_method_collection` `if_required` and `trial_settings.end_behavior.missing_payment_method`, only on a session that has the trial), `discount` (one coupon id or promotion code id, sent as `discounts`; not with `allowPromotionCodes`), `adjustableQuantity` (sent as `adjustable_quantity` on the line item; `minimum` 1 and `maximum` 99 by default), `invoiceCreation` (one-off prices only: `invoice_creation` with the user id in the invoice metadata; the invoice handlers skip that invoice), `billingAddressCollection` (`auto` or `required`) `saveAddressToCustomer` (sent as `customer_update` with `address` set to `auto`) and `trialDays` (see [Trial days](#trial-days)).[^stripe-checkout-create] A price without an entry gets none of them, and none can come from the request. When the config is defined, an unknown option name, a value an option does not allow, a key that is not a price id, and `customerCreation` (see below) are refused. A catalogue price is known only at sale time: `trialDays` on one that the catalogue sells in payment mode is refused then, with the code `invalid_price_options`, before Stripe or the customer store is touched. Every other combination is sent as set. A price sold from the catalogue takes the options of its id.

`automaticTax` makes Checkout collect the billing address information that tax calculation needs, and the kit sends `customer_update[address]=auto` with it, because Stripe's test mode refused the session for a customer with no address without it.[^stripe-checkout-create] `saveAddressToCustomer` sends the same setting without automatic tax and is off unless set: with `address` set to `auto`, Stripe says Checkout "will automatically determine whether to update the provided Customer object using details from the session". The kit always sends an existing customer, so either option can change the address stored on the customer in Stripe. Stripe's guide for taxes at Checkout shows `customer_update[address]=auto` in its example for an existing customer and says it makes Checkout calculate tax from the billing address given in the session.[^stripe-tax-checkout] Automatic tax needs Stripe Tax settings and registrations. There is no `customerCreation` option: the kit always sends an existing customer, and a test-mode run showed that Stripe refuses `customer_creation` (`always` and `if_required`) together with `customer`, so the option could never work. `automaticTax` and tax ID collection have been run against Stripe's test API; the other options are covered with a fake Stripe client.

## Trial days

The option `trialDays` sets the length of a free trial in days. It is sent as `subscription_data.trial_period_days` on the session of a subscription price.[^stripe-free-trials] It comes from the server-side configuration only: nothing in the request can set or change it. It must be a whole number from 1 to 730; Stripe's guide gives 2 years (730 days) as the longest trial, and the shortest, 1 day, is this kit's own choice. It is refused when the config is defined for a price that the allowlist sells in payment mode, and at sale time with `invalid_price_options` for a catalogue price sold in payment mode. By default Checkout still collects a payment method for the trial, because the kit does not set `payment_method_collection`.[^stripe-free-trials]

A user has the trial of a price once. A config that sets `trialDays` on any price must also pass `trials`, a trial store: `createFirestoreTrialStore(db)` keeps one document per user and price in `stripeTrials` (a hash of the user id and price id is the document id; the document holds the user id, the price id, whether the trial is claimed, the id of the claim and the time of the last change), and `createMemoryTrialStore()` is for tests. Before the session is created the function claims the trial for that user and price in one transaction. The first claim wins and the session carries the trial days; a later session for the same user and price is created without a trial. If Stripe rejects the create call, the claim is released, which marks the document as not claimed and deletes nothing, so the user keeps the trial. After a timeout or a server error Stripe may have made the session, so the claim is kept, and if none was made the user is not offered the trial again. Each claim has an id, which the session carries in `trialClaimId`; only that id frees it (see the upgrade note in `docs/operations.md`). The record is made when the session is created, not when the customer finishes paying, so a user who abandons the page and comes back is offered the same price without a trial. The record is for the server only: no client rule reads it. Stripe's pages read do not describe a check against repeat trials, so this rule is the kit's.

Once a trial has started, the subscription sync stores the trial end (`trialEnd`) from the subscription fetched from Stripe, and the claims hook treats `trialing` as entitled by default.

## One subscription per price

Before it claims a trial or creates a session for a subscription price, the function lists the user's subscriptions to that price (`subscriptions.list`, every status) and refuses with `already_subscribed` when one is active, trialing, past due, unpaid or paused: the same refusal as the payment sheet, so a user cannot pay twice by starting a second Checkout. An expired or cancelled subscription does not count, one that is `incomplete` with no completed session of its own answers `payment_pending` (the payment sheet's, payable for up to 23 hours; the sheet in turn expires open sessions, see `src/payment-sheet/close-checkout.ts`, and treats the prices of a `priceGroups` group as one, as Checkout does), and a customer created in the same call holds nothing, so no list is made. A refusal uses up no trial. If Stripe cannot list the subscriptions the answer is `upstream_error` and no session is created. An app that sells several subscriptions to the same price to one user (for example by seat) uses `quantities` instead. A completed session whose subscription is still `incomplete` (a payment being processed) counts as held.

Open sessions are checked too (`src/checkout/one-session.ts`). The kit marks each subscription session with the price and a digest of the request. An open session with the same digest is handed out again; any other open session for the price is expired first. While an open session is less than a minute old and is not the single one asked for, nothing is expired and the answer is `session_conflict`. A replaced session passes its trial on and no longer releases the claim. The idempotency key covers the parameters sent, the sessions and subscriptions seen and a ten-minute window, so calls that send the same request share one session. After creating, the function waits a second, reads again, hands out only the oldest open session and expires its own when another is older. A failed read or expiry is `upstream_error`; a session made just before a failed read is left open and not expired, because a call that shares its idempotency key may be handing it out, and the next call finds it. The one-minute rule alone depends on the app's clock: a wrong one changes when a session is replaced, never how many can be paid. The installation guide lists what remains possible.

## Answers

| Situation | Code |
|---|---|
| No usable user id | `unauthenticated` |
| Price or url is not a string, or the request carries tax rates | `invalid_request` |
| Price id not on the allowlist | `price_not_allowed` |
| A catalogue price that Checkout cannot sell here (a metered price) | `price_not_supported` |
| Success or cancel url not on the allowlist | `url_not_allowed` |
| Any other fault, such as Stripe unavailable or a customer or trial store failure, or the url is missing or not https | `upstream_error` |
| Stripe refused the request itself (a 400, 401 or 403 answer), so a retry cannot fix it | `upstream_rejected` |
| `trialDays` on a catalogue price sold in payment mode | `invalid_price_options` |
| The user already holds a subscription to a subscription price (active, trialing, past due, unpaid or paused), or paid for one that is processing | `already_subscribed` |
| Another session of the user for the price was made at the same moment | `session_conflict` |
| A subscription to the price waits for its first payment | `payment_pending` |
| The `erased` store, when given, marks the user as erased | `user_erased` |
| Test-mode key, answer not test mode | `live_mode_refused` |
| Live-mode key, answer not live mode | `mode_mismatch` |

A refusal carries the code and nothing else. Log lines carry a fixed code (and the mode on success), never a user id, price, customer, url or error message.

## The Stripe client and the key

`createStripeClient` is the one place the kit reads a Stripe key. It calls `assertStripeApiKey` first: a secret or restricted key of test or live mode is accepted and its mode becomes the client's `mode`; a publishable or malformed key throws before a client exists, and the message never contains the value. A session that is not test mode is still refused. It sends the API version in `STRIPE_API_VERSION`, which is the version the locked `stripe` package pins; a test fails when a package upgrade moves that pin.

The customer can also be created earlier, when the user is created: see [Customer on user creation](/concepts/auth-customer.md). Both paths share one mapping and one idempotency key.

## What was tested

Most automated tests use a fake Stripe client and an in-memory store, and no request is made to Stripe's API. The Firestore customer store is also checked on the Firestore emulator: one customer and one document for concurrent first writers, a second checkout reusing the customer from a new function instance, and the stored shape.

`scripts/smoke-checkout.mjs` runs the function by hand against the Stripe test sandbox (it is not part of `npm run ci` or any workflow). It creates one test product and one one-off test price, then makes two simultaneous first checkout requests for one throwaway user. A pass means both requests succeed, both return a Checkout url on the host `checkout.stripe.com`, and both use the same customer. Nothing is paid: creating a Checkout Session needs no card. The script covers payment mode only; it does not cover subscription mode or a live-mode key (the script takes a test-mode key only).

Not verified: the webhook with real subscription events, a real Firestore database.

## Not included

A Firestore store, App Check, a per-user rate limit, and the callable wrapper are not included.

[^stripe-checkout-create]: Create a Checkout Session (Stripe API reference, read 19 Nov 2026).
[^stripe-success-page]: Custom success page (Stripe documentation, read 28 Dec 2026).
[^stripe-tiered-pricing]: Tiered pricing (Stripe documentation, read 22 Nov 2026).
[^stripe-usage-based]: Usage-based billing (Stripe documentation, read 22 Nov 2026).
[^stripe-idempotency]: Idempotent requests (Stripe API reference, read 19 Nov 2026).
[^stripe-tax-checkout]: Collect taxes in Checkout (Stripe documentation, read 20 Nov 2026).
[^stripe-free-trials]: Free trials with Checkout (Stripe documentation, read 22 Nov 2026).
