---
type: Reference
title: Customer on user creation
description: How the optional Auth user-created handler gives a new user a Stripe customer and a stored mapping, why a repeat delivery makes no second customer, and what the Preview status means.
status: draft
generated: { by: process:documentation, at: "2026-11-20T12:00:00Z" }
stale_after: "2027-02-20T00:00:00Z"
sources:
  - id: stripe-errors
    resource: https://docs.stripe.com/api/errors
    title: Errors (Stripe API reference)
  - id: firebase-auth-events
    resource: https://firebase.google.com/docs/functions/auth-events
    title: Firebase Authentication triggers (Cloud Functions for Firebase)
  - id: firebase-retries
    resource: https://firebase.google.com/docs/functions/retries
    title: Retry asynchronous functions (Cloud Functions for Firebase)
  - id: firebase-manage-users
    resource: https://firebase.google.com/docs/auth/admin/manage-users
    title: Manage users (Firebase documentation)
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
3. It logs `customer_created` or `customer_exists`. From the event only the user id goes to Stripe, in the customer's metadata; a `customerMetadata` setting adds the server's own entries, and then the idempotency key also holds a hash of them. The email and name in the event are never sent and never logged.

A repeat delivery, another event for the same user, or a checkout that ran first finds the mapping and creates nothing. Two deliveries at the same time use one key, so Stripe answers one customer.[^stripe-idempotency] A failure logs `upstream_error` and throws a new error whose message is only `customer creation failed`, with no cause: the platform logs what a trigger throws, and a Stripe error carries a message with details of the failed request,[^stripe-errors] which does not belong in those logs. Nothing is recorded, so a retry runs the whole step again.

## When a user is deleted

`createCustomerOnUserDeleted({ store, stripe })` returns a handler for an Auth user-deleted event. First it ends what can still bill the mapped customer: open Checkout Sessions are expired and subscription schedules and subscriptions canceled at once, which cannot be undone; `cancelSubscriptions: false` leaves Stripe as it is. A failure rejects and keeps the mapping. Then it removes the deleted user's mapping from the customer store (`remove`, which both kit stores have): the payment, invoice, subscription, entitlement and event records stay, and the Stripe customer is not deleted. It logs `mapping_removed`, `mapping_absent` or `invalid_user` and nothing else. A repeat delivery finds no mapping and changes nothing; an event with no usable user id is skipped; a store failure is rethrown, so a retry is safe.

Deleting many users at once with the Admin SDK (`deleteUsers`) does not trigger user-deleted handlers, because a batch delete fires no event for each user.[^firebase-manage-users] Those users' mappings stay, and so do their subscriptions, until `createDeletedUsersCheck` finds them or you remove them by hand; deleting users one at a time fires the event for each. The check lists the customer mappings (`listMappings` of both customer stores), asks Auth for the user ids 100 at a time and reports the ones that Auth says are gone (`gone`). It only reports unless `endBilling` is given a list of user ids that you reviewed from a report: for those that Auth still says are gone at a second look, billing is ended and the mapping removed with the step of the user-deleted handler. With `erase: { users, eraseUser }` instead (also off by default, and not with `endBilling`) it calls the owner's erase function for those users behind the same two looks and guards. Nothing is ended or erased when no user is found alive or when more than `maxGone` users are gone, because a wrong setup (another project, the emulator host variable, an empty answer) makes every user look gone. Only an explicit not-found for the user id counts as gone: an Auth error, a timeout, an answer that does not name the user or an invalid user id is counted as `unchecked` and ends nothing. With an Identity Platform tenant, a project-level `getAuth()` does not see the tenant's users, so every tenant user looks gone to the check and no claim is set or cleared for them: pass a lookup or an Auth that asks the right tenant. The trigger is in Preview like the user-created one.

## Preview status

The Auth triggers are in Preview: no service level and no deprecation policy.[^firebase-auth-events] Delivery is at least once, so the handler has to be repeat safe. No event is sent for a first sign-in with a custom token. By default a failed invocation is not retried and the event is dropped; when retry is turned on, the window is 24 hours for second generation functions.[^firebase-retries] For the user-created trigger none of this affects correctness: the checkout function creates the customer on first use, and the trigger only brings that step forward. The user-deleted trigger is different: turn retry on for it (`onUserDeleted({ retry: true }, ...)`). If its event is dropped (no retry, a fault longer than the retry window, or a bulk delete with `deleteUsers`, which fires no event), the Auth user is gone but the customer mapping and the subscriptions stay, and the user goes on being billed until billing is ended by hand.

Stripe keeps an idempotency key for at least 24 hours, so a delivery after that reads the mapping first and does not depend on the key.

## What was tested

Tests use a fake Auth event delivered twice, concurrently and after a failure, with a fake Stripe client and both the in-memory and the Firestore store (on a fake database). No call was made to Stripe or to Firebase. The user-deleted handler was tested the same way, with a fake event delivered twice, and its store on the Firestore emulator. The trigger itself was not run in the Firebase emulator.

[^firebase-auth-events]: Firebase Authentication triggers (read 20 Nov 2026).
[^firebase-retries]: Retry asynchronous functions (read 20 Nov 2026).
[^stripe-idempotency]: Idempotent requests (Stripe API reference, read 20 Nov 2026).
[^firebase-manage-users]: Manage users (Firebase documentation, read 20 Nov 2026).
[^stripe-errors]: Errors (Stripe API reference, read 26 Nov 2026).
