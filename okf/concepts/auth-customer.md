---
type: Reference
title: Customer on user creation
description: How the optional Auth user-created handler gives a new user a Stripe customer and a stored mapping, why a repeat delivery makes no second customer, and what the Preview status means.
status: draft
generated: { by: process:documentation, at: "2026-11-20T12:00:00Z" }
stale_after: "2027-02-20T00:00:00Z"
sources:
  - id: firebase-auth-events
    resource: https://firebase.google.com/docs/functions/auth-events
    title: Firebase Authentication triggers (Cloud Functions for Firebase)
  - id: firebase-retries
    resource: https://firebase.google.com/docs/functions/retries
    title: Retry asynchronous functions (Cloud Functions for Firebase)
  - id: stripe-idempotency
    resource: https://docs.stripe.com/api/idempotent_requests
    title: Idempotent requests (Stripe API reference)
tags: [checkout, auth]
---
# Customer on user creation

`createCustomerOnUserCreated` is a plain factory: it takes a Stripe client and the customer store and returns a handler for an Auth user-created event. The caller wires the handler to the trigger. It is off unless the caller does so.

## What one event does

1. It reads the user id from the event. A missing, empty, over-long or malformed id is skipped with the log code `invalid_user`; nothing is written and Stripe is not called.
2. It calls the same `ensureCustomer` that the checkout function uses: look the user up in the store; if there is no customer, create one under the idempotency key `customerIdempotencyKey(uid)` and record the mapping, the first writer winning.
3. It logs `customer_created` or `customer_exists`. Only the user id goes to Stripe, in the customer's metadata. The email and name in the event are never sent and never logged.

A repeat delivery, another event for the same user, or a checkout that ran first finds the mapping and creates nothing. Two deliveries at the same time use one key, so Stripe answers one customer.[^stripe-idempotency] A failure logs `upstream_error` and is rethrown; nothing is recorded, so a retry runs the whole step again.

## Preview status

The Auth triggers are in Preview: no service level and no deprecation policy.[^firebase-auth-events] Delivery is at least once, so the handler has to be repeat safe. No event is sent for a first sign-in with a custom token. By default a failed invocation is not retried and the event is dropped; when retry is turned on, the window is 24 hours for second generation functions.[^firebase-retries] None of this affects correctness: the checkout function creates the customer on first use. The trigger only brings that step forward.

Stripe keeps an idempotency key for at least 24 hours, so a delivery after that reads the mapping first and does not depend on the key.

## What was tested

Tests use a fake Auth event delivered twice, concurrently and after a failure, with a fake Stripe client and both the in-memory and the Firestore store (on a fake database). No call was made to Stripe or to Firebase. The trigger itself was not run in the Firebase emulator.

[^firebase-auth-events]: Firebase Authentication triggers (read 20 Nov 2026).
[^firebase-retries]: Retry asynchronous functions (read 20 Nov 2026).
[^stripe-idempotency]: Idempotent requests (Stripe API reference, read 20 Nov 2026).
