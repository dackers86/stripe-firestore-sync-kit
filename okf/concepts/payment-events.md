---
type: Reference
title: Payment events
description: How one-off payment events are handled, what is written for each, and what is not handled.
status: draft
generated: { by: process:documentation, at: "2026-11-21T12:00:00Z" }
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
  - id: stripe-refund
    resource: https://docs.stripe.com/api/refunds/object
    title: The Refund object (Stripe API reference)
  - id: stripe-dispute
    resource: https://docs.stripe.com/api/disputes/object
    title: The Dispute object (Stripe API reference)
  - id: stripe-fulfilment
    resource: https://docs.stripe.com/checkout/fulfillment
    title: Fulfil orders with Checkout (Stripe documentation)
  - id: stripe-session-retrieve
    resource: https://docs.stripe.com/api/checkout/sessions/retrieve
    title: Retrieve a Checkout Session (Stripe API reference)
  - id: stripe-event-types
    resource: https://docs.stripe.com/api/events/types
    title: Types of events (Stripe API reference)
tags: [webhook, payments, firestore]
---
# Payment events

`createPaymentHandlers({ stripe, payments })` returns handlers to pass as `handlers` to the [Webhook handler](/concepts/webhook-handler.md). They keep one document per payment, in the `stripePayments` collection, with the PaymentIntent id as the document id. An order with nothing to pay has no PaymentIntent and is kept under its Checkout Session id (`cs_...`).

## What is handled and what is written

| Event type | What happens |
| --- | --- |
| `payment_intent.succeeded` | The PaymentIntent is fetched from Stripe and its state is written. |
| `payment_intent.processing` | The same, with the status `processing`, for a payment that settles later.[^stripe-event-types] |
| `payment_intent.payment_failed` | The same, with Stripe's short error code in `failureCode` when it gives one. |
| `payment_intent.canceled` | The same, with the status `canceled` and no failure code. Stripe sends it when a PaymentIntent is canceled.[^stripe-event-types] A canceled payment is final: a later fetch that shows an earlier state does not bring it back. |
| `checkout.session.completed` in payment mode | The PaymentIntent the session names is fetched and written. A session in any other mode is skipped with the code `not_a_payment`. |
| `checkout.session.async_payment_succeeded` in payment mode | The same fetch and write. A delayed payment method settles after the session completes, so the completion writes `processing` and this event brings the settled state.[^stripe-fulfilment] |
| `checkout.session.async_payment_failed` in payment mode | The same fetch and write, with `failureCode` when Stripe gives one. |
| `checkout.session.expired` | The session is fetched and recorded under `stripeCheckoutSessions/{id}` (see below). |

| `charge.refunded` | The charge is fetched and the payment document gets refund flags (see below). Stripe sends it for partial refunds too.[^stripe-event-types] |
| `refund.created`, `refund.updated`, `refund.failed`, `charge.refund.updated` | With a client that can fetch a refund: the refund is fetched, then its charge, and the document gets the refund flags as the charge shows them now.[^stripe-event-types] |
| `charge.dispute.created` | The dispute is fetched and the payment document gets `disputed: true`. |

The payment document holds `status`, `amount`, `currency`, `firebaseUid`, `customerId` (when the payment has a customer), `created`, `observedAt` and `failureCode` (null when there is none). It holds no card data, email, address or event body. Price and product ids are not stored.

## Why the payment is fetched again

Stripe does not guarantee the order of events and may send one more than once.[^stripe-webhooks] The event body is therefore used only to learn which payment changed. The handler fetches the PaymentIntent and writes what Stripe says now, so a late, repeated or forged body cannot set a status.[^stripe-payment-intent]

## Order and repeats

* A second delivery of an event is answered by the event record and does no work.
* The handler reads the document's revision before it fetches, and a write is accepted only on that revision; else it fetches again, up to five times, then the delivery fails and Stripe sends it again. No clock is compared: `observedAt`, the time the fetch started, orders nothing. This assumes, unverified, that a fetch begun after a change returns it (see `docs/operations.md`).
* A `succeeded` or `canceled` payment replaces an unfinished one whatever the revision; between two finished states the revision decides.
* A payment that is `succeeded` or `canceled` is never moved back to an unfinished state.
* Writing is a merge, so fields that other events add to the same document are kept.

## Refund and dispute flags

`createFlagHandlers({ stripe, flags })` sets flags on the payment document and decides nothing about money. `refund.created` and `refund.updated` set the same refund flags as `refund.failed` and `charge.refund.updated`: the event names the refund, and the flags and the amount are written from its charge as Stripe says it now, so a failed or reduced refund brings them back down and a repeat delivery changes nothing. A refund or dispute whose payment document is not written yet waits for it, and is skipped once the charge is a week old, for a dispute too, which reads the charge to count from it and not from when the dispute was opened. The week is counted from the charge's creation, not from the PaymentIntent's, which for an invoice is set when the invoice is finalised, well before the payment.

| Field | Meaning |
| --- | --- |
| `refunded` | Some amount was refunded, including a partial refund. |
| `amountRefunded` | The largest refunded amount seen, in the smallest currency unit. |
| `fullyRefunded` | Stripe's own flag: the charge is fully refunded. A partial refund leaves it false.[^stripe-charge] |
| `disputed` | A customer has disputed the payment. |
| `disputeStatus` | The dispute's status as Stripe reported it: `warning_needs_response`, `warning_under_review`, `warning_closed`, `needs_response`, `under_review`, `appeal_needs_response`, `appeal_under_review`, `won`, `lost` or `prevented`, or null for any other word (Stripe's list says "possible values include").[^stripe-dispute] |
| `disputeObservedAt` | The time in milliseconds when the kit started the fetch that gave `disputeStatus`. |

Flags only go up, so a late or repeated event cannot undo one. `charge.dispute.created`, `charge.dispute.updated` (sent when the dispute is updated, usually with evidence) and `charge.dispute.closed` (sent when the status changes to a closing one such as `lost`, `won` or `warning_closed`) all fetch the dispute again and write its status; the status can change, so it is written only if the dispute revision of the document is unchanged since just before the fetch (`disputeObservedAt` orders nothing), and nothing is decided about the money. The refund fields follow the same rule with their own revision, and can go down when a refund fails. See `docs/operations.md`.[^stripe-event-types] Writing a flag or the status leaves the payment's own fields as they are. A dispute can carry no payment id; the handler then reads the payment from the disputed charge.[^stripe-dispute] If the payment has no document yet, the handler throws, nothing is recorded and Stripe delivers the event again once the payment handler has written it; if the payment is seven days old or more and still has no document, the handler writes the document from the PaymentIntent it fetched, with the same fields as the payment handlers, and sets the flag (when the `payments` store is passed to `createFlagHandlers`, as the function kit does), so a payment that is written late, by a backfill for example, finds the flag already set; without the store the event is skipped (`payment_not_recorded`) so that Stripe stops delivering it, and its flag is not set. A refund or dispute on a subscription invoice follows the same age rule, but the invoice handlers write that document, so when the payment is seven days old (counted from the PaymentIntent, not from the invoice's creation, so an old invoice that is paid now still waits) and there is still no invoice document the event is skipped (`invoice_not_recorded`) and no flag is kept. A payment with no user id never gets a document, so its refund or dispute event is skipped (`no_user_id`). Other skip codes are `payment_not_recorded`, `invoice_not_recorded`, `no_charge_id`, `no_dispute_id`, `no_payment_id`, `live_object`, `mode_mismatch` and `object_mismatch`. The refund reason, the disputed amount, the dispute reason and any evidence are not stored; only the status word is.

A refund object can carry more than the handlers read, for example the `application` property and the `reference` and `reference_status` fields under `destination_details`.[^stripe-refund] A refund event is accepted with them: the handlers take only the refund id from the event, the client copies only the id, charge, payment intent and status of the fetched refund, and none of the other fields is stored. Tested with a synthetic refund event.

## Delayed payment methods

Stripe sends `checkout.session.async_payment_succeeded` when a delayed payment method finally succeeds and `checkout.session.async_payment_failed` when it fails.[^stripe-event-types] Both events carry the session, and both take the same path as the completion: the handler reads the PaymentIntent id from the session, fetches the PaymentIntent and writes its state. The state in the event body is never used. The same rules hold as for the other payment events: a repeat is answered by the event record, a payment fetched before the stored write is not written, a succeeded or canceled payment never moves back, and a late failure event cannot undo a success. A session in another mode, one with no payment id and a payment with no user id are skipped with a code.

## Expired sessions

`createSessionHandlers({ stripe, sessions })` handles `checkout.session.expired`. A session is `open`, `complete` or `expired`, and an expired session gets no further processing.[^stripe-session] The handler fetches the session[^stripe-session-retrieve] and records it only when Stripe says its status is `expired`; if not, the event is skipped with `not_expired`. The document under `stripeCheckoutSessions/{id}` holds `status`, `mode`, `firebaseUid` (from the session metadata the checkout function writes), `created`, `expiresAt` and `observedAt`. It holds no email, address, link or event body. A session with no user id, an object of another mode than the key's, a mismatched object and a body with no session id are skipped with codes (`no_user_id`, `live_object` or `mode_mismatch`, `object_mismatch`, `no_session_id`). A completed session is never replaced by an expired one, and the write merges into the document like the payment writes. This event is used by no other handler, so the registry can be passed to the webhook handler alone or through `composeHandlers`.

## Wiring it with other handlers

`checkout.session.completed` is also a subscription event: the subscription sync fetches and stores the subscription of a session in subscription mode. Pass both registries through `composeHandlers(paymentHandlers, subscriptionHandlers)`: the payment handler skips a session that is not in payment mode and the other handler does its own part, and the event is recorded once. See [Webhook handler](/concepts/webhook-handler.md).

## Skipped events

An event is recorded as skipped, and nothing is written, when: the payment has no `firebaseUid` in its metadata (`no_user_id`); the body names no payment id of the form `pi_...` (`no_payment_id`); the fetched object is not in the mode of the key (`live_object` or `mode_mismatch`) or is not the payment named (`object_mismatch`); the session is not in payment mode (`not_a_payment`). The code is kept on the event record as `skipCode` and is in the log line. If the fetch or the write fails, nothing is recorded and the handler answers 500 so that Stripe delivers the event again.

## Not handled

Every other event type is recorded as skipped by the webhook handler. In particular, nothing here handles subscriptions or any money decision, and an async payment event for a session that is not in payment mode is skipped. The dispute funds events `charge.dispute.funds_withdrawn` and `charge.dispute.funds_reinstated` are also skipped: they report movements of the account balance, which the kit does not track, and the outcome of a dispute already arrives with `charge.dispute.closed` (the reasons are in `docs/features.md`, under Event types without a handler). Invoices are described in [Invoice events](/concepts/invoice-events.md).

The kit records these setup intent event types as intentionally skipped: `setup_intent.canceled`, `setup_intent.created`, `setup_intent.requires_action`, `setup_intent.setup_failed` and `setup_intent.succeeded`. The kit keeps no record of a setup intent, so each event is answered 200 and recorded and logged as skipped, and nothing is written. The client-side setup intents of the payment sheet are a separate flow. The test `test/setup-intent-skipped-types.test.ts` (in the repository, not in the package) checks each one.

## What the tests cover

With a fake Stripe client and a fake Firestore, and, for the stores, on the Firestore emulator. No real Stripe call and no real project were used. The fake replaces a document on set unless a merge is asked for, as Firestore does, and the emulator tests check that a payment write keeps the refund and dispute flags and that a flag write keeps the payment fields. The fields were checked against the Stripe API reference pages.[^stripe-session][^stripe-event-types] The reference page does not describe the `code` of a payment error, so `failureCode` is kept only when it is present and has a plain lower case shape.

[^stripe-webhooks]: Receive Stripe events in your webhook endpoint (Stripe documentation, read 19 Nov 2026).
[^stripe-payment-intent]: The PaymentIntent object (Stripe API reference, read 19 Nov 2026).
[^stripe-session]: The Checkout Session object (Stripe API reference, read 19 Nov 2026).
[^stripe-charge]: The Charge object (Stripe API reference, read 19 Nov 2026).
[^stripe-dispute]: The Dispute object (Stripe API reference, read 19 Nov 2026).
[^stripe-fulfilment]: Fulfil orders with Checkout (Stripe documentation, read 20 Nov 2026).
[^stripe-session-retrieve]: Retrieve a Checkout Session (Stripe API reference, read 20 Nov 2026).
[^stripe-event-types]: Types of events (Stripe API reference, read 19 Nov 2026).
[^stripe-refund]: The Refund object (Stripe API reference, read 26 Nov 2026).
