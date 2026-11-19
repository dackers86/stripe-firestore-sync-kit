---
type: Reference
title: Invoice events
description: How invoice events are handled, what is written for each, and what is not handled.
status: draft
generated: { by: process:documentation, at: "2026-11-19T21:30:00Z" }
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
tags: [webhook, invoices, firestore]
---
# Invoice events

`createInvoiceHandlers({ stripe, invoices })` returns handlers to pass as `handlers` to the [Webhook handler](/concepts/webhook-handler.md). They keep one document per invoice, in the `stripeInvoices` collection, with the invoice id as the document id. They work like the [Payment events](/concepts/payment-events.md) handlers.

## What is handled and what is written

| Event type | What happens |
| --- | --- |
| `invoice.paid` | The invoice is fetched from Stripe and its state is written. Stripe sends it when a payment attempt succeeds or the invoice is marked as paid outside Stripe.[^stripe-event-types] |
| `invoice.payment_failed` | The same. Stripe sends it when a payment attempt fails.[^stripe-event-types] |

The document holds `status`, `amountDue`, `amountPaid`, `currency`, `firebaseUid`, `customerId` (when there is one), `subscriptionId` (when the invoice belongs to a subscription), `created` and `observedAt`. It holds no email, address, card data or event body. The hosted invoice link is left out: the reference describes it as a page where customers view and pay an invoice and does not say that it is safe to keep, so it is not stored.[^stripe-invoice]

The subscription id is only a reference. Subscription state is kept by the subscription handlers, not here.

## Where the user id and the subscription id come from

The current API puts the subscription id and a snapshot of the subscription metadata under `parent.subscription_details`.[^stripe-invoice] The checkout function writes the user id into the subscription metadata, so the user id is read from that snapshot. An invoice with no such id (for example one not made by a subscription) is skipped.

## Why the invoice is fetched again, order and repeats

Stripe does not guarantee the order of events and may send one more than once.[^stripe-webhooks] The event body is used only to learn which invoice changed. The same rules as for payments apply: a second delivery does no work, a write from an earlier fetch never replaces one from a later fetch, a `paid` or `void` invoice is never moved back to an earlier status, and writing is a merge.

## Skipped events

An event is recorded as skipped, and nothing is written, when the invoice has no `firebaseUid` in its subscription metadata (`no_user_id`), the body names no invoice id of the form `in_...` (`no_invoice_id`), the fetched object is not test mode (`live_object`) or is not the invoice named (`object_mismatch`). If the fetch or the write fails, nothing is recorded and the answer is 500, so Stripe delivers the event again.

## Not handled

Every other event type is recorded as skipped by the webhook handler. Nothing here handles `invoice.created`, `invoice.finalized`, `invoice.voided` or `invoice.payment_action_required`, or changes subscription state, refunds or disputes.

## What was verified

Only with a fake Stripe client and a fake Firestore. No real Stripe call and no real database were used, and the mapping of the real Stripe object into the kit's flat shape has no test.

[^stripe-webhooks]: Receive Stripe events in your webhook endpoint (Stripe documentation, read 19 Nov 2026).
[^stripe-invoice]: The Invoice object (Stripe API reference, read 19 Nov 2026).
[^stripe-event-types]: Types of events (Stripe API reference, read 19 Nov 2026).
