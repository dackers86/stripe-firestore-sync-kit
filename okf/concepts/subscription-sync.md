---
type: Reference
title: Subscription sync
description: How a subscription event makes the kit fetch the subscription from Stripe again and keep its state in Firestore in order, what is stored, and what is not verified yet.
status: draft
generated: { by: process:documentation, at: "2026-11-19T21:30:00Z" }
stale_after: "2027-02-19T00:00:00Z"
sources:
  - id: stripe-sub-webhooks
    resource: https://docs.stripe.com/billing/subscriptions/webhooks
    title: Using webhooks with subscriptions (Stripe documentation)
  - id: stripe-sub-object
    resource: https://docs.stripe.com/api/subscriptions/object
    title: The Subscription object (Stripe API reference)
  - id: stripe-sub-retrieve
    resource: https://docs.stripe.com/api/subscriptions/retrieve
    title: Retrieve a subscription (Stripe API reference)
tags: [subscriptions, firestore, webhook]
---
# Subscription sync

The sync turns a Stripe event into one fact: which subscription changed. It then fetches that subscription from Stripe and stores what Stripe says now. The event body is a notification and nothing in it, other than the subscription id, is read.

The sync takes an optional `afterWrite` hook, called once the store has accepted a state and never for a skipped older or terminal write; a failure in it makes the webhook answer 500. The optional claims hook in [Claims and entitlements](/concepts/claims-and-entitlements.md) uses it.

## Which events

`createSubscriptionHandlers` returns handlers for `customer.subscription.created`, `.updated` and `.deleted`, and for `invoice.paid` and `invoice.payment_failed`. Stripe's guidance is to follow the subscription events and, after an invoice event, to retrieve the subscription and check its status rather than assume it.[^stripe-sub-webhooks] An invoice event names its subscription under `parent.subscription_details.subscription`; an invoice without one is ignored.

## What is stored

One document per subscription, `stripeSubscriptions/{subscriptionId}`: the user id, the customer id, the status, the price ids, the current period end, whether it cancels at the period end, and `syncedAt`, the time the subscription was fetched. The period end is read from the subscription's items (the latest of them), because that is where Stripe keeps it.[^stripe-sub-object]

The user id is the `firebaseUid` that the checkout function writes into the subscription's metadata and its customer's metadata. The fetch expands the customer, which the object reference marks as expandable.[^stripe-sub-object] A subscription without a user id, a live-mode subscription, or one Stripe does not know is skipped without a write.

## Keeping state in order

Stripe can deliver events more than once and out of order, so the order of arrival never decides the state.

* Every handler fetches the current subscription, so an old event cannot bring old state with it.
* Each write carries the time its fetch started. A write whose fetch started earlier than the stored one is skipped (`skipped_older`), which covers two events handled at the same time on different function instances. The stored `syncedAt` and the fetch time come from the clock of the machine that ran the function, so the rule assumes those clocks agree within a fraction of a second.
* A canceled subscription stays canceled: canceled is a terminal state that cannot be updated.[^stripe-sub-webhooks] A later fetch that shows another status is skipped (`skipped_terminal`).
* A repeated delivery is answered by the event record and does no work. A failed fetch or write answers 500 and records nothing, so Stripe sends the event again; the handlers are safe to run twice.

## Using it with other handlers

The webhook handler takes one handler per event type, so a kit that handles payments and subscriptions joins the registries:

```ts
handlers: composeHandlers(paymentHandlers, subscriptionHandlers)
```

where `subscriptionHandlers` is the result of `createSubscriptionHandlers`. The sync handles `customer.subscription.*`, `invoice.paid` and `invoice.payment_failed`; it does not handle `checkout.session.completed`, because the new subscription arrives as `customer.subscription.created`. When another part of the kit handles the same invoice types, `composeHandlers` runs each handler in turn and records the event once; if one fails, the others still run, then the event answers 500 and Stripe sends it again. The sync is safe to run twice: it fetches the current state and a second write of the same fetch leaves the same document. See [Webhook handler](/concepts/webhook-handler.md).

A subscription that is skipped (no subscription id, not found, live mode, no user id) is recorded as skipped with a fixed code: `no_subscription`, `not_found`, `live_refused` or `no_uid`.

## Verified and not verified

Verified with fakes: the stored fields, state written from the fetch rather than the event body, a duplicate, two events racing with the older fetch finishing last, a deleted subscription, an invoice event with the subscription as an id or an object, a failed fetch followed by a retry, the skip codes, and the sync joined with another handler through `composeHandlers`. The Firestore stores are verified against a fake of the transaction behaviour; see [Webhook handler](/concepts/webhook-handler.md).

Verified with the Firestore emulator (see [Run the tests](/playbooks/run-the-tests.md)): the stored fields with timestamps for the period end and the fetch time, newer state kept against an older fetch, a cancellation kept, two writes at the same time ending with the later fetch in either order, and the whole path from a signed event through the webhook handler, the event record and the subscription document, including a duplicate, two events racing, a deleted subscription and a failed fetch followed by a retry.

Not verified: real Stripe subscription events, a real Firestore database, or the security rules deployed to one (the rules are checked on the emulator; see [Security rules](/concepts/security-rules.md)). The pages read do not state how `expand` works on the retrieve call, so the `expand` of the customer is checked only against the object reference.[^stripe-sub-retrieve]

[^stripe-sub-webhooks]: Using webhooks with subscriptions (Stripe documentation, read 19 Nov 2026).
[^stripe-sub-object]: The Subscription object (Stripe API reference, read 19 Nov 2026).
[^stripe-sub-retrieve]: Retrieve a subscription (Stripe API reference, read 19 Nov 2026).
