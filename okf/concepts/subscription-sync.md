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
  - id: stripe-fulfillment
    resource: https://docs.stripe.com/checkout/fulfillment
    title: Fulfil orders (Stripe documentation)
  - id: stripe-event-types
    resource: https://docs.stripe.com/api/events/types
    title: Types of events (Stripe API reference)
  - id: stripe-sub-object
    resource: https://docs.stripe.com/api/subscriptions/object
    title: The Subscription object (Stripe API reference)
  - id: stripe-sub-retrieve
    resource: https://docs.stripe.com/api/subscriptions/retrieve
    title: Retrieve a subscription (Stripe API reference)
  - id: stripe-attention
    resource: https://docs.stripe.com/billing/subscriptions/manage-subscriptions-requiring-attention
    title: Subscriptions that require attention (Stripe documentation)
  - id: stripe-attention-change
    resource: https://docs.stripe.com/changelog/endive/2026-12-16/subscriptions-collection-details
    title: Subscription collection details (Stripe changelog)
tags: [subscriptions, firestore, webhook]
---
# Subscription sync

The sync turns a Stripe event into one fact: which subscription changed. It then fetches that subscription from Stripe and stores what Stripe says now. The event body is a notification and nothing in it, other than the subscription id, is read.

The sync takes an optional `afterWrite` hook, called once the store has accepted a state and never for a skipped older or terminal write; a failure in it makes the webhook answer 500. The optional claims hook in [Claims and entitlements](/concepts/claims-and-entitlements.md) uses it.

## Which events

`createSubscriptionHandlers` returns handlers for `customer.subscription.created`, `.updated`, `.deleted`, `.paused`, `.resumed`, `.trial_will_end`, `.pending_update_applied` and `.pending_update_expired`, and for `invoice.paid`, `invoice.payment_failed`, `invoice.finalization_failed` and `invoice.finalized`. Stripe's guidance is to follow the subscription events and, after an invoice event, to retrieve the subscription and check its status rather than assume it.[^stripe-sub-webhooks] A paused event is sent when a subscription enters the status `paused` (not when only payment collection is paused), a resumed event when a paused subscription is no longer paused, and the trial-ending event three days before a trial is scheduled to end, or at once when a trial is ended early.[^stripe-event-types] Like the others, each one only names the subscription: the state is fetched again, so the stored status is the status Stripe reports, and `customer.subscription.trial_will_end` records the trial end in the document. On `customer.subscription.pending_update_applied` and `customer.subscription.pending_update_expired` the subscription is read again in the same way, so the stored items and status are those Stripe reports after the pending update was applied or ran out, under the same ordering rules. The last two are there for the attention state (see below): Stripe's pages on it name no event that is sent when it is set or cleared, so a failed finalization and a later finalization each make the kit fetch the subscription again. An invoice event names its subscription under `parent.subscription_details.subscription`; an invoice without one is ignored.

The kit records these subscription schedule event types as intentionally skipped: `subscription_schedule.aborted`, `subscription_schedule.canceled`, `subscription_schedule.completed`, `subscription_schedule.created`, `subscription_schedule.expiring`, `subscription_schedule.released` and `subscription_schedule.updated`. They are listed on [Stripe's subscriptions webhooks page](https://docs.stripe.com/billing/subscriptions/webhooks) and on the [Stripe event types page](https://docs.stripe.com/api/events/types). Each is answered 200 and logged as skipped, and the stored subscription is not changed. A test keeps this behaviour in place.

## What is stored

One document per subscription, `stripeSubscriptions/{subscriptionId}`: the user id, the customer id, the status, the price ids, `items` (the price id and quantity of each item, the quantity null where Stripe gives none, as for a metered price), `pauseCollection` (null, or the behaviour of a paused payment collection and the date it resumes, null when none is set), the current period end, whether it cancels at the period end, `cancelAt` (a date: when the subscription is set to end, or null) and `canceledAt` (a date: when cancellation was asked for, or null), `trialEnd` (a date, or null when there is no trial), `requiresAttention` (null, or the reason, the invoice id and the time of the failure as a date, see below), `created` (a date: when Stripe created the subscription, or null for a document stored before the kit kept it) `syncedAt`, the time the subscription was fetched, and `revision`, a random mark that every write changes. While a subscription that moved to another user still waits for the `afterWrite` run for the user it left, the document also has `movedFrom`, the list of those user ids (at most 20); each id is removed once its run has succeeded, and removing it does not change `revision`. The period end is read from the subscription's items (the latest of them), because that is where Stripe keeps it.[^stripe-sub-object]

Which fields are kept: beyond those the claims and ordering need, the record keeps the items with their price ids and quantities, and the pause of payment collection, so an application can show what is subscribed and whether collection is paused. Each comes from the subscription object (`items` and `pause_collection`) and no field outside that object is stored.[^stripe-sub-object] The items are those the retrieved object lists; a longer list is not read page by page. A pause of collection leaves the status as Stripe reports it, and is separate from the status `paused`. A document stored before these fields were kept has neither until its next sync.

To know that a subscription will end, read `cancelAt`, not `cancelAtPeriodEnd`. A customer who cancels in the Stripe customer portal, with the portal set to cancel at the period end, leaves `cancel_at_period_end` false and sets `cancel_at` and `canceled_at`; a cancellation set through the API with `cancel_at_period_end` true sets the same two fields.[^stripe-sub-object] A document stored before these two fields were kept has them null until its next sync.

**Subscriptions that require attention.** When an invoice of a subscription cannot be finalized, Stripe sets `collection_details.requires_attention` on the subscription with the reason (`failed_invoice_finalization`), the invoice id and the time of the failure. The status does not change, the subscription keeps generating invoices, and Stripe states that the property does not change the customer's access.[^stripe-attention][^stripe-attention-change] The record keeps it as `requiresAttention`, from the fetched subscription only, and writes null when Stripe reports none or the object does not carry it. So a stored status of `active` does not mean that the latest invoice could be collected: an application that provisions from the status alone should also read `requiresAttention`. Stripe clears the property some time after that invoice, or a later invoice of the subscription, is finalized, so a record can show it for a while after the cause is fixed, until the next fetch. The claims are still built from the status alone: the kit does not withhold access for this state. Withholding would turn a billing or tax setup problem on the seller's side into a lock-out of a paying customer, and the state is in the record for an application that wants to decide otherwise. A document stored before this field was kept has none until its next sync.

The user id is the `firebaseUid` that the checkout function writes into the subscription's metadata and its customer's metadata. The fetch expands the customer, which the object reference marks as expandable.[^stripe-sub-object] A subscription without a user id, a subscription whose `livemode` is not the mode of the source's key (`live_refused` or `mode_mismatch`), or one Stripe does not know is skipped without a write.

## Keeping state in order

Stripe can deliver events more than once and out of order, so the order of arrival never decides the state.

* Every handler fetches the current subscription, so an old event cannot bring old state with it.
* The sync reads the record's revision before it fetches, and a write is accepted only on that revision, in one transaction; no clock is compared. Else it logs `conflict` and starts over with a new fetch, up to five attempts, then fails with `WriteConflictError` so that Stripe sends the event again. This assumes, unverified, that a fetch begun after a change returns it. The document holds `revision`, a random mark, and `syncedAt`, which orders nothing. The other stores of the kit still order by instance clocks; see `docs/operations.md`.
* A canceled subscription stays canceled: canceled is a terminal state that cannot be updated.[^stripe-sub-webhooks] A fetch that shows another status is skipped (`skipped_terminal`). A canceled state replaces another status whatever the revision; between two canceled states the revision decides.
* A repeated delivery is answered by the event record and does no work. A failed fetch or write answers 500 and records nothing, so Stripe sends the event again; the handlers are safe to run twice.

## Subscriptions with no user link

The user id comes from the subscription's metadata, or else its customer's.[^stripe-sub-object] When neither has it (the customer was deleted, or the user id was removed from it), the sync keeps the user id that the store already holds for the subscription when that record is for the same customer, writes the new state and runs the claims hook, so a cancellation still reaches the user; the stored user must still pass the erased-user check. A store without the optional `storedUser` read skips such a subscription as before. Otherwise the sync cannot name a user. With the optional `unlinked` store it keeps the subscription instead of dropping it: `stripeUnlinkedSubscriptions/{subscriptionId}` holds the customer id, the status, the price ids, the time the state was observed, `expiresAt` and `revision`, and nothing about a person. The collection is for the server only and closed to clients in `firestore.rules`. A subscription whose customer Stripe reports as deleted is never kept there, because it can no longer be linked, and a record kept earlier for it is removed. The event is still skipped as `no_uid`, and the log line carries `unlinkedCount`, how many records are kept (counted up to 100). A write is accepted only on the revision read before its fetch, with the canceled rule of the subscription store, whatever the observed times say. After writing one, the sync starts over if the subscription record changed since its fetch.

`createUnlinkedAttachHandlers` handles `customer.created` and `customer.updated`. The event only names the customer: for each unlinked subscription of that customer (at most 100 per event) the handler fetches the subscription again, which reads the user id from the customer as it is now, and sends it through the same write and the same `afterWrite` hook as any subscription event, so the user's claim is recomputed from all of the user's subscriptions. When the state is stored the record is removed; a record whose customer still has no user stays. A failure throws, the record stays and Stripe's repeat delivery attaches it. Attaching twice changes nothing, a state fetched before the stored write is not written, as for any write, and a subscription that is later stored with a user by its own event, or that Stripe no longer has, has its record removed. The app can call `attachUnlinkedSubscriptions` itself, for example right after it records a customer-to-user mapping, and `countUnlinkedSubscriptions` returns the number of records (up to a limit, default 1000) for monitoring.

Limits: a user link that is added in Stripe without a `customer.created` or `customer.updated` event, and without a call to attach, is not picked up until one of them happens. A subscription whose customer is never linked stays. Records are not deleted by the kit except on attach: `expiresAt` is a date a Firestore time-to-live policy can use, the kit does not create one, and without one a record stays until it is attached. Tested with fakes and on the Firestore emulator; not with a real Stripe account.

## Using it with other handlers

The webhook handler takes one handler per event type, so a kit that handles payments and subscriptions joins the registries:

```ts
handlers: composeHandlers(paymentHandlers, subscriptionHandlers)
```

where `subscriptionHandlers` is the result of `createSubscriptionHandlers`. The sync handles `customer.subscription.*`, `invoice.paid` and `invoice.payment_failed`, and a `checkout.session.completed` event for a session in subscription mode: it fetches the subscription the session names and stores it before the endpoint answers, so the usual purchase is stored by the time the buyer reaches the success page (Stripe holds the redirect for up to 10 seconds while the endpoint answers this event[^stripe-fulfillment]). A session in any other mode is skipped with `not_a_subscription`, and the new subscription still arrives as `customer.subscription.created`, so the second write finds the same state. With a queued endpoint the event is answered before the worker runs it, so Stripe's hold does not cover the sync there. Pass the registry through `composeHandlers` together with the payment handlers, which handle the same event type; a registry that is merged with a spread instead of `composeHandlers` keeps only the last handler of this type. When another part of the kit handles the same invoice types, `composeHandlers` runs each handler in turn and records the event once; if one fails, the others still run, then the event answers 500 and Stripe sends it again. The sync is safe to run twice: it fetches the current state and a second write of the same fetch leaves the same document. See [Webhook handler](/concepts/webhook-handler.md).

A subscription that is skipped (no subscription id, not found, another mode, no user id) is recorded as skipped with a fixed code: `no_subscription`, `not_found`, `live_refused`, `mode_mismatch` or `no_uid`. The attach handlers skip with `no_customer_id`, `no_unlinked` (the customer has none) or `still_unlinked` (it has some, and none could be attached).

## Verified and not verified

For the paused, resumed and trial-ending events: a pause and a resume written from the fetched state, a late pause after a resume that does not replace it, a late resume that does not undo a cancellation, a repeat delivery, the trial end stored as a date or null, and the same on the Firestore emulator. Because the claim and entitlement hooks run after a write, a pause or resume reaches them at once; a paused subscription is not an active status, so it clears the claim.

Verified with fakes: the stored fields, state written from the fetch rather than the event body, a duplicate, two events racing with the older fetch finishing last, a deleted subscription, an invoice event with the subscription as an id or an object, a failed fetch followed by a retry, the skip codes, and the sync joined with another handler through `composeHandlers`. The Firestore stores are verified against a fake of the transaction behaviour; see [Webhook handler](/concepts/webhook-handler.md).

Verified with the Firestore emulator (see [Run the tests](/playbooks/run-the-tests.md)): the stored fields with timestamps for the period end and the fetch time, newer state kept against an older fetch, a cancellation kept, two writes at the same time ending with the later fetch in either order, and the whole path from a signed event through the webhook handler, the event record and the subscription document, including a duplicate, two events racing, a deleted subscription and a failed fetch followed by a retry.

Not verified: real Stripe subscription events, a real Firestore database, or the security rules deployed to one (the rules are checked on the emulator; see [Security rules](/concepts/security-rules.md)). The pages read do not state how `expand` works on the retrieve call, so the `expand` of the customer is checked only against the object reference.[^stripe-sub-retrieve]

[^stripe-fulfillment]: Fulfil orders (Stripe documentation, read 28 Dec 2026).
[^stripe-sub-webhooks]: Using webhooks with subscriptions (Stripe documentation, read 19 Nov 2026).
[^stripe-sub-object]: The Subscription object (Stripe API reference, read 19 Nov 2026).
[^stripe-attention]: Subscriptions that require attention (Stripe documentation, read 23 Dec 2026).
[^stripe-attention-change]: Subscription collection details (Stripe changelog, read 23 Dec 2026).
[^stripe-sub-retrieve]: Retrieve a subscription (Stripe API reference, read 19 Nov 2026).
[^stripe-event-types]: Types of events (Stripe API reference, read 20 Nov 2026).
