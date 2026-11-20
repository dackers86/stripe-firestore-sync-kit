---
type: Reference
title: Payment events
description: How one-off payment events are handled, what is written for each, and what is not handled.
status: draft
generated: { by: process:documentation, at: "2026-11-19T21:00:00Z" }
stale_after: "2027-02-19T00:00:00Z"
sources:
  - id: stripe-webhooks
    resource: https://docs.stripe.com/webhooks
    title: Receive Stripe events in your webhook endpoint
  - id: stripe-payment-intent
    resource: https://docs.stripe.com/api/payment_intents/object
    title: The PaymentIntent object (Stripe API reference)
  - id: stripe-session
    resource: https://docs.stripe.com/api/checkout/sessions/object
    title: The Checkout Session object (Stripe API reference)
  - id: stripe-charge
    resource: https://docs.stripe.com/api/charges/object
    title: The Charge object (Stripe API reference)
  - id: stripe-dispute
    resource: https://docs.stripe.com/api/disputes/object
    title: The Dispute object (Stripe API reference)
  - id: stripe-event-types
    resource: https://docs.stripe.com/api/events/types
    title: Types of events (Stripe API reference)
tags: [webhook, payments, firestore]
---
# Payment events

`createPaymentHandlers({ stripe, payments })` returns handlers to pass as `handlers` to the [Webhook handler](/concepts/webhook-handler.md). They keep one document per payment, in the `stripePayments` collection, with the PaymentIntent id as the document id.

## What is handled and what is written

| Event type | What happens |
| --- | --- |
| `payment_intent.succeeded` | The PaymentIntent is fetched from Stripe and its state is written. |
| `payment_intent.payment_failed` | The same, with Stripe's short error code in `failureCode` when it gives one. |
| `checkout.session.completed` in payment mode | The PaymentIntent the session names is fetched and written. A session in any other mode is skipped with the code `not_a_payment`. |

| `charge.refunded` | The charge is fetched and the payment document gets refund flags (see below). Stripe sends it for partial refunds too.[^stripe-event-types] |
| `charge.dispute.created` | The dispute is fetched and the payment document gets `disputed: true`. |

The payment document holds `status`, `amount`, `currency`, `firebaseUid`, `customerId` (when the payment has a customer), `created`, `observedAt` and `failureCode` (null when there is none). It holds no card data, email, address or event body. Price and product ids are not stored.

## Why the payment is fetched again

Stripe does not guarantee the order of events and may send one more than once.[^stripe-webhooks] The event body is therefore used only to learn which payment changed. The handler fetches the PaymentIntent and writes what Stripe says now, so a late, repeated or forged body cannot set a status.[^stripe-payment-intent]

## Order and repeats

* A second delivery of an event is answered by the event record and does no work.
* `observedAt` is the time the kit started the fetch. A write from an earlier fetch never replaces one from a later fetch.
* A payment that is `succeeded` or `canceled` is never moved back to an unfinished state.
* Writing is a merge, so fields that other events add to the same document are kept.

## Refund and dispute flags

`createFlagHandlers({ stripe, flags })` sets flags on the payment document and decides nothing about money.

| Field | Meaning |
| --- | --- |
| `refunded` | Some amount was refunded, including a partial refund. |
| `amountRefunded` | The largest refunded amount seen, in the smallest currency unit. |
| `fullyRefunded` | Stripe's own flag: the charge is fully refunded. A partial refund leaves it false.[^stripe-charge] |
| `disputed` | A customer has disputed the payment. |

Flags only go up, so a late or repeated event cannot undo one, and writing a flag leaves the payment's own fields as they are. A dispute can carry no payment id; the handler then reads the payment from the disputed charge.[^stripe-dispute] If the payment has no document yet, the handler throws, nothing is recorded and Stripe delivers the event again once the payment handler has written it. A payment with no user id never gets a document, so its refund or dispute event is skipped (`no_user_id`). Other skip codes are `no_charge_id`, `no_dispute_id`, `no_payment_id`, `live_object` and `object_mismatch`. The refund reason, the disputed amount, the dispute reason and any evidence are not stored.

## Wiring it with other handlers

`checkout.session.completed` is also a subscription event. Pass both registries through `composeHandlers(paymentHandlers, subscriptionHandlers)`: the payment handler skips a session that is not in payment mode and the other handler does its own part, and the event is recorded once. See [Webhook handler](/concepts/webhook-handler.md).

## Skipped events

An event is recorded as skipped, and nothing is written, when: the payment has no `firebaseUid` in its metadata (`no_user_id`); the body names no payment id of the form `pi_...` (`no_payment_id`); the fetched object is not test mode (`live_object`) or is not the payment named (`object_mismatch`); the session is not in payment mode (`not_a_payment`). The code is kept on the event record as `skipCode` and is in the log line. If the fetch or the write fails, nothing is recorded and the handler answers 500 so that Stripe delivers the event again.

## Not handled

Every other event type is recorded as skipped by the webhook handler. In particular, nothing here handles subscriptions, refunds or disputes. Invoices are described in [Invoice events](/concepts/invoice-events.md).

## What was verified

With a fake Stripe client and a fake Firestore, and, for the stores, on the Firestore emulator. No real Stripe call and no real project were used. The fake replaces a document on set unless a merge is asked for, as Firestore does, and the emulator tests check that a payment write keeps the refund and dispute flags and that a flag write keeps the payment fields. The fields were checked against the Stripe API reference pages.[^stripe-session][^stripe-event-types] The reference page does not describe the `code` of a payment error, so `failureCode` is kept only when it is present and has a plain lower case shape.

[^stripe-webhooks]: Receive Stripe events in your webhook endpoint (Stripe documentation, read 19 Nov 2026).
[^stripe-payment-intent]: The PaymentIntent object (Stripe API reference, read 19 Nov 2026).
[^stripe-session]: The Checkout Session object (Stripe API reference, read 19 Nov 2026).
[^stripe-charge]: The Charge object (Stripe API reference, read 19 Nov 2026).
[^stripe-dispute]: The Dispute object (Stripe API reference, read 19 Nov 2026).
[^stripe-event-types]: Types of events (Stripe API reference, read 19 Nov 2026).
