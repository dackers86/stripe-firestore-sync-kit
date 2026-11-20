---
type: Reference
title: Checkout session
description: How the checkout function turns a signed-in user and an allowlisted price into a hosted Stripe Checkout url, what it refuses, and what is not proven yet.
status: draft
generated: { by: process:documentation, at: "2026-11-19T18:30:00Z" }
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
tags: [checkout, security]
---
# Checkout session

`createCheckoutSession` is a plain function: it takes the signed-in user's id and a price choice and returns a result. It does not depend on Firebase; it is not yet wired into a callable Cloud Function. The Stripe client and the customer store are passed in as small interfaces, so the tests use fakes and need no key or network.

## What one call does

1. The user id must be present (a visible string of 1 to 128 characters). In a callable function it comes from the platform's verified auth context, never from the request data.
2. The price id must be on the allowlist in the config, or, when a synced catalogue is passed in (see [Product and price catalogue](/concepts/catalogue.md)), a price the catalogue sells. The allowlist also fixes the mode: a price is sold in `payment` or `subscription` mode, and the caller cannot change that. For a price sold from the catalogue the mode follows the price type.[^stripe-checkout-create]
3. The success and cancel urls must be exact entries of their allowlists (the first entry is the default). There is no prefix or pattern matching, so a lookalike host, a trailing slash or a query string is refused.
4. Only then does the function touch the customer store and Stripe. It looks up the Stripe customer for the user id; if there is none it creates one, with the user id in the customer metadata and an idempotency key made from a hash of the user id (Stripe advises against personal identifiers in keys), and records the mapping (the first writer wins). The mapping can be kept in Firestore: `createFirestoreCustomerStore(db)` keeps one document per user in `stripeCustomers`, keyed by a hash of the user id because a user id may hold characters that a document id cannot, with the user id, the customer id and the time recorded. Its `putIfAbsent` runs in one transaction that creates the document only when there is none, so two first checkouts for one user at the same time end with one customer, the first writer's, and both answer it. A second checkout, also from a restarted function, finds the stored customer and creates none. The mapping is for the server only: no client rule reads it (see [Security rules](/concepts/security-rules.md)). The in-memory store remains for tests and local runs, and the Firestore store is off unless it is passed in. Stripe does not save the result of a request that conflicts with one still running under the same key, so a concurrent first call can be refused although the other call worked: the function then looks the stored customer up again before it answers an error.[^stripe-idempotency] The kit trusts this mapping, not anything the caller sends.
5. It creates a hosted Checkout Session for one unit of the price, with the user id in the session metadata and in the payment or subscription metadata, so later events carry it.[^stripe-checkout-create]
6. It returns `{ ok: true, url }` and nothing else. The url must be an https url, and a session that is not in test mode is refused.

## Tax ID collection

The optional config setting `taxIdCollection` asks Checkout to collect a tax ID: `optional` sends `tax_id_collection` enabled and not required, `if_supported` sends it enabled and required when collection is supported for the billing address country.[^stripe-checkout-create] It applies to every session the function creates, comes from the configuration only, and nothing in the request can set or change it. Another value is refused when the config is defined. It is off when absent. The pages read do not say whether an existing customer needs `customer_update` set to collect a tax ID, so that is not checked here; the setting has been exercised with a fake Stripe client only.
## Options per price

The config `options` maps a price id to options for that price's sessions: `customerCreation` (`always` or `if_required`, sent as `customer_creation`, payment mode only), `automaticTax` (sent as `automatic_tax` enabled), `allowPromotionCodes` (sent as `allow_promotion_codes`), `billingAddressCollection` (`auto` or `required`) and `saveAddressToCustomer` (sent as `customer_update` with `address` set to `auto`).[^stripe-checkout-create] A price without an entry gets none of them, and none can come from the request. When the config is defined, an unknown option name, a value an option does not allow, a key that is not a price id, and `customerCreation` on an allowlisted price sold in subscription mode are refused. A catalogue price is known only at sale time: `customerCreation` on one that the catalogue sells in subscription mode is refused then, with the code `invalid_price_options`, before Stripe or the customer store is touched. Every other combination is sent as set. A price sold from the catalogue takes the options of its id.

`automaticTax` makes Checkout collect the billing address information that tax calculation needs, and `automaticTax` alone does not change the customer.[^stripe-checkout-create] `saveAddressToCustomer` is a separate option and is off unless set: with `address` set to `auto`, Stripe says Checkout "will automatically determine whether to update the provided Customer object using details from the session". The kit always sends an existing customer, so enabling it, with or without `automaticTax`, can change the address stored on the customer in Stripe. Stripe's guide for taxes at Checkout shows `customer_update[address]=auto` in its example for an existing customer and says it makes Checkout calculate tax from the billing address given in the session.[^stripe-tax-checkout] Automatic tax needs Stripe Tax settings and registrations. The pages read do not say what happens when `customer_creation` is sent together with a `customer`, which the kit always sends, or when an existing customer has no address. None of the options has been run in a Stripe sandbox; they are covered with a fake Stripe client.

## Answers

| Situation | Code |
|---|---|
| No usable user id | `unauthenticated` |
| Price or url is not a string | `invalid_request` |
| Price id not on the allowlist | `price_not_allowed` |
| Success or cancel url not on the allowlist | `url_not_allowed` |
| Stripe or the store failed, or the url is missing or not https | `upstream_error` |
| `customerCreation` set on a catalogue price sold in subscription mode | `invalid_price_options` |
| Stripe answers a live-mode session | `live_mode_refused` |

A refusal carries the code and nothing else. Log lines carry a fixed code (and the mode on success), never a user id, price, customer, url or error message.

## The Stripe client and the key

`createStripeClient` is the one place the kit reads a Stripe key. It calls `assertTestModeKey` first, so a live key, a restricted key or anything malformed throws before a client exists, and the message never contains the value. It sends the API version in `STRIPE_API_VERSION`, which is the version the locked `stripe` package pins; a test fails when a package upgrade moves that pin.

The customer can also be created earlier, when the user is created: see [Customer on user creation](/concepts/auth-customer.md). Both paths share one mapping and one idempotency key.

## What was tested

Most automated tests use a fake Stripe client and an in-memory store, and no request is made to Stripe's API. The Firestore customer store is also checked on the Firestore emulator: one customer and one document for concurrent first writers, a second checkout reusing the customer from a new function instance, and the stored shape.

The function was also run once against the Stripe test sandbox, by hand, on 19 Nov 2026, with the smoke script (`scripts/smoke-checkout.mjs`, not part of `npm run ci` or any workflow). The script created one test product and one one-off test price, then made two simultaneous first checkout requests for one throwaway user. Both requests succeeded, both returned a Checkout url on the host `checkout.stripe.com`, and both used the same customer. Nothing was paid: creating a Checkout Session needs no card. That is one run in payment mode, so it shows that the real call works and that two simultaneous first requests ended on one customer in that run; it does not show how Stripe behaves across many runs, in subscription mode, or for a live-mode key (which the kit refuses).

Not verified: the webhook with real subscription events, a real Firestore database.

## Not included

A Firestore store, App Check, a per-user rate limit, the callable wrapper and the emulator test suite are not included. Quantity is fixed at one.

[^stripe-checkout-create]: Create a Checkout Session (Stripe API reference, read 19 Nov 2026).
[^stripe-idempotency]: Idempotent requests (Stripe API reference, read 19 Nov 2026).
[^stripe-tax-checkout]: Collect taxes in Checkout (Stripe documentation, read 20 Nov 2026).
