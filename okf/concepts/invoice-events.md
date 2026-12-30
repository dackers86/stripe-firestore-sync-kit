---
type: Reference
title: Invoice events
description: How invoice events are handled, what is written for each, and what is not handled.
status: draft
generated: { by: process:documentation, at: "2026-11-21T12:00:00Z" }
stale_after: "2027-02-19T00:00:00Z"
sources:
  - id: stripe-webhooks
    resource: https://docs.stripe.com/webhooks
    title: Receive Stripe events in your webhook endpoint
  - id: stripe-invoice
    resource: https://docs.stripe.com/api/invoices/object
    title: The Invoice object (Stripe API reference)
  - id: stripe-event-types
    resource: https://docs.stripe.com/api/events/types
    title: Types of events (Stripe API reference)
  - id: stripe-subscription-webhooks
    resource: https://docs.stripe.com/billing/subscriptions/webhooks
    title: Using webhooks with subscriptions (Stripe documentation)
  - id: stripe-create-preview
    resource: https://docs.stripe.com/api/invoices/create_preview
    title: Create a preview invoice (Stripe API reference)
  - id: stripe-invoice-transitions
    resource: https://docs.stripe.com/invoicing/integration/workflow-transitions
    title: Invoice workflow transitions (Stripe documentation)
tags: [webhook, invoices, firestore]
---
# Invoice events

`createInvoiceHandlers({ stripe, invoices })` returns handlers to pass as `handlers` to the [Webhook handler](/concepts/webhook-handler.md). They keep one document per invoice, in the `stripeInvoices` collection, with the invoice id as the document id. They work like the [Payment events](/concepts/payment-events.md) handlers.

## What is handled and what is written

| Event type | What happens |
| --- | --- |
| `invoice.paid` | The invoice is fetched from Stripe and its state is written. Stripe sends it when a payment attempt succeeds or the invoice is marked as paid outside Stripe.[^stripe-event-types] |
| `invoice.payment_failed` | The same. Stripe sends it when a payment attempt fails.[^stripe-event-types] |
| `invoice.finalized` | The same. Stripe sends it when a draft invoice becomes open and ready to be paid.[^stripe-event-types] |
| `invoice.voided` | The same, with the status `void`. Stripe sends it when an open invoice is voided.[^stripe-event-types][^stripe-invoice-transitions] A void invoice is final: a later fetch that shows an unfinished state does not replace it. |
| `invoice.marked_uncollectible` | The same, with the status `uncollectible`. Stripe sends it when an open invoice is marked uncollectible.[^stripe-event-types][^stripe-invoice-transitions] The invoice can still be paid or voided afterwards, so it is not final. |
| `invoice.payment_action_required` | The same, with `paymentActionRequired` set to true. Stripe sends it when a payment attempt needs the customer to act, such as a 3D Secure check. The invoice stays open.[^stripe-event-types] |
| `invoice.upcoming` | Stripe sends it a few days before a subscription renews; the days are set under Upcoming renewal events in the Dashboard.[^stripe-subscription-webhooks] The object in the event carries no invoice id, so there is nothing to fetch by id. The handler reads only the subscription id from the event, asks Stripe for a preview of that subscription's next invoice (the create-preview call, which creates and charges nothing),[^stripe-create-preview] and writes it under the document id `upcoming_` plus the subscription id, with the status `upcoming`. The next preview replaces it. When Stripe has no next invoice (`invoice_upcoming_none`), the stored preview is removed on the revision read before the preview call, like a write. Only when the Stripe client has `createPreview`; `createInvoiceStripeClient` has it. Stripe does not send the event for invoices sent by email (`send_invoice`). |

The document holds `status`, `amountDue`, `amountPaid`, `currency`, `firebaseUid`, `customerId` (when there is one), `subscriptionId` (when the invoice belongs to a subscription), `paymentActionRequired`, `created` and `observedAt`. `paymentActionRequired` is set to true by `invoice.payment_action_required` while the invoice is open. `invoice.payment_failed` and `invoice.finalized` on an invoice that is still open leave it as it was (false when nothing is stored), because either can arrive after the action was asked for; every other event writes false. It holds no email, address, card data or event body. The hosted invoice link is left out: the reference describes it as a page where customers view and pay an invoice and does not say that it is safe to keep, so it is not stored.[^stripe-invoice]

The subscription id is only a reference. Subscription state is kept by the subscription sync, not here.

## Where the user id and the subscription id come from

The current API puts the subscription id and a snapshot of the subscription metadata under `parent.subscription_details`.[^stripe-invoice] The checkout function writes the user id into the subscription metadata, so the user id is read from that snapshot. An invoice with no such id (for example one not made by a subscription, or one whose user id is only in the Stripe customer's metadata) is skipped as `no_user_id`; the customer is not read for a user id. The webhook handler or the worker logs the skip when it has a `log` function.

## Why the invoice is fetched again, order and repeats

Stripe does not guarantee the order of events and may send one more than once.[^stripe-webhooks] The event body is used only to learn which invoice changed. The same rules as for payments apply: a second delivery does no work, the handler reads the document's revision before it fetches and a write is accepted only on that revision, with no clock compared (`observedAt` orders nothing), a `paid` or `void` invoice replaces an unfinished one whatever the revision and is never moved back to an unfinished status, between two final states the revision decides, and writing is a merge.

## Wiring it with the subscription sync

The subscription sync handles the same two event types, because an invoice event changes a subscription's status (see [Subscription sync](/concepts/subscription-sync.md)). The webhook handler takes one handler per event type, so the two are joined:

```ts
handlers: composeHandlers(invoiceHandlers, subscriptionHandlers)
```

where `invoiceHandlers` is the result of `createInvoiceHandlers` and `subscriptionHandlers` the result of `createSubscriptionHandlers`. For `invoice.paid` and `invoice.payment_failed`, each handler fetches its own object, the invoice handler writes `stripeInvoices/{id}` and the sync writes the subscription, and the event is recorded once. If one handler skips (for example the invoice has no user id), the other still does its work and the event counts as applied. If both skip, the event is recorded as skipped. If either fails, the other still runs, nothing is recorded, the answer is 500 and Stripe delivers the event again. Both write the state of a fresh fetch, so running them twice leaves the same documents. See [Webhook handler](/concepts/webhook-handler.md).

## Skipped events

An event is recorded as skipped, and nothing is written, when the invoice has no `firebaseUid` in its subscription metadata (`no_user_id`), the body names no invoice id of the form `in_...` (`no_invoice_id`), the fetched object is not in the mode of the key (`live_object` or `mode_mismatch`) or is not the invoice named (`object_mismatch`). If the fetch or the write fails, nothing is recorded and the answer is 500, so Stripe delivers the event again.

The kit records these invoice event types as intentionally skipped: `invoice.overdue`, `invoice.overpaid`, `invoice.will_be_due`, `invoice.payment_attempt_required` and `invoice_payment.paid`. They are listed on the [Stripe event types page](https://docs.stripe.com/api/events/types). Each is answered 200 and logged as skipped, and no invoice is written. A test keeps this behaviour in place.

`invoice.finalization_failed` does not write an invoice either, but the subscription sync fetches the subscription named in it again, to keep the attention state described in [Subscription sync](/concepts/subscription-sync.md); without the sync's handlers it is answered 200 and logged as skipped.

## Not handled

Every other event type is recorded as skipped by the webhook handler. Nothing here handles `invoice.created` (a draft; it must still be answered successfully, because Stripe delays finalizing invoices for up to 72 hours when it is not), `invoice.sent` (an email was sent; nothing about the invoice changes) or `invoice.deleted` (drafts only, and the kit stores no draft from the events it handles), or changes subscription state, refunds or disputes. The reasons for each decision are in `docs/features.md`, under Event types without a handler.

## What the tests cover

With a fake Stripe client and a fake Firestore, and, for the store, on the Firestore emulator (an invoice write keeps the fields it does not own). The subscription and invoice handlers are tested together for the paid and payment-failed events: both succeeding, either one skipping, both skipping, and either one failing followed by a retry. Each other event type, an out-of-order delivery and a repeat delivery are covered with a fake Stripe client, and the upcoming document's ordering was checked on the emulator. No real Stripe call and no real database were used, and the mapping of the real Stripe object into the kit's flat shape has no test.

[^stripe-webhooks]: Receive Stripe events in your webhook endpoint (Stripe documentation, read 19 Nov 2026).
[^stripe-invoice]: The Invoice object (Stripe API reference, read 19 Nov 2026).
[^stripe-event-types]: Types of events (Stripe API reference, read 19 Nov 2026).
[^stripe-subscription-webhooks]: Using webhooks with subscriptions (Stripe documentation, read 20 Nov 2026).
[^stripe-create-preview]: Create a preview invoice (Stripe API reference, read 20 Nov 2026).
[^stripe-invoice-transitions]: Invoice workflow transitions (Stripe documentation, read 20 Nov 2026): an open invoice moves to paid, void or uncollectible, and an uncollectible invoice to paid or void.
