---
type: Reference
title: Customer records
description: How the optional customer event handlers keep a small record per Stripe customer, what is kept and what is not.
status: draft
generated: { by: process:documentation, at: "2026-11-21T12:00:00Z" }
stale_after: "2027-02-20T00:00:00Z"
sources:
  - id: stripe-event-types
    resource: https://docs.stripe.com/api/events/types
    title: Types of events (Stripe API reference)
  - id: stripe-tax-id
    resource: https://docs.stripe.com/api/tax_ids/object
    title: The Tax ID object (Stripe API reference)
  - id: stripe-tax-id-list
    resource: https://docs.stripe.com/api/customer_tax_ids/list
    title: List all customer tax IDs (Stripe API reference)
  - id: stripe-customer-object
    resource: https://docs.stripe.com/api/customers/object
    title: The Customer object (Stripe API reference)
tags: [customers, firestore]
---
# Customer records

`createCustomerRecordHandlers({ stripe, customers })` returns handlers for `customer.created`, `customer.updated` and `customer.deleted`.[^stripe-event-types] They are off unless created and passed to the webhook handler. They keep one document per Stripe customer, in `stripeCustomerRecords` with the customer id as the document id. This is not the user-to-customer mapping in `stripeCustomers`, which is closed to clients.

## What happens

An event only names the customer. The handler fetches the customer from Stripe again and writes what Stripe says now, so an old event cannot put old state in place. The user id is the `firebaseUid` in the customer's metadata, which the checkout function and the Auth handler write. A customer without one, a live-mode customer, and one that is not the customer the event named are skipped with a code (`no_user_id`, `live_object`, `object_mismatch`) and nothing is written.

## What is kept

`firebaseUid`, `taxExempt` (`none`, `exempt` or `reverse`, or null), `deleted`, `created` (Stripe's time) and `observedAt` (when the kit started the fetch) and `revision` (a random mark that every write changes). The Customer object also carries an email, a name, a phone number, an address and other metadata;[^stripe-customer-object] none of them is read or stored.

## Tax IDs

When the Stripe client has `taxIds.list` (the real client does), the customer events also list the customer's tax IDs, and `customer.tax_id.created`, `customer.tax_id.updated` and `customer.tax_id.deleted` are handled too.[^stripe-event-types] `customer.created` and `customer.updated` list the tax IDs with the same call and write the list in the same transaction as the customer fields, so a record carries its tax IDs from its first write and does not depend on which event arrives first; if the list call fails the answer is 500 and nothing is written, not even the customer fields, so Stripe delivers the event again. Without `taxIds.list` the customer events make no list call and write no list. A tax ID event names a customer; the handler fetches the customer, for its user id, and lists its tax IDs, and replaces the record's `taxIds` list with the id, type and verification status of each. The status is `pending`, `verified`, `unverified` or `unavailable`, or null for anything else.[^stripe-tax-id] The value of a tax ID, the verified name and the verified address are not read or stored. The list is replaced whole, so a deleted tax ID disappears. At most 100 tax IDs are listed (the page's largest `limit`);[^stripe-tax-id-list] `taxIdsTruncated` is true when there are more.

The list and the customer fields share one `revision`, so they are written together and one write never holds the other back: a write on a revision that is no longer the record's is not made, and its handler fetches again. `taxIdsObservedAt` records when the list was fetched. A tax ID event for a deleted record, a deleted customer, a live-mode customer or a customer with no user id writes nothing. It also writes nothing when no record exists yet (`unknown_customer`): a record starts with a customer event, so a tax ID event alone never creates a partial one. Such an event is recorded as skipped and is not retried, which is harmless: the customer event that creates the record lists the tax IDs itself, whichever of the two arrives first. The tax ID events page does not state that the event carries the customer id; the tax ID object has a `customer` field, and an event without one is skipped (`no_customer_id`).

## Order, repeats and deletion

- Every write stores a new random `revision`. The handler reads the record's revision before it fetches, and a write is accepted only on that revision, in one transaction; no clock is compared. Else it fetches again, up to five times, then the delivery fails and Stripe sends it again. A record written by an earlier version has no `revision`; it reads as the time it was written, so stored documents need no migration. A write that would change nothing, because the record already holds the same fields and tax IDs, is not made, and the revision and the times stay as they were. A deletion needs no revision. A repeat delivery of one event is recorded once. Fields that other code sets on the document are kept.
- `customer.deleted` marks a stored record deleted, clears `taxExempt` and keeps the user id. A deleted customer is not brought back by a later `customer.updated`. A deleted customer the kit never stored has no user id to attach, so the event is skipped (`unknown_customer`).
- Because that deletion can be handled while an earlier event is still on its way to its first write, `customer.created` and `customer.updated` read the customer once more after they write, and mark the record deleted when Stripe then reports it deleted or no longer has it. A failure of that read answers 500, and the retry marks the record. It costs one more customer read for each of these events.
- A failed fetch or write answers 500 with nothing recorded, so Stripe delivers the event again.

## Discount events

The kit records these customer discount event types as intentionally skipped: `customer.discount.created`, `customer.discount.updated` and `customer.discount.deleted`. It keeps no record of a discount, so each event is answered 200 and recorded and logged as skipped, and nothing is written. The test `test/customer-discount-skipped-types.test.ts` checks each one.

## Security rules

A signed-in client may read a record whose `firebaseUid` is its own user id and may write nothing. See [Security rules](/concepts/security-rules.md).

## What the tests cover

With a fake Stripe client and a fake Firestore, and, for the store and the rules, on the Firestore emulator, where a burst of events for one customer also runs through the queued endpoint and the worker: each event, a tax-exempt change, a deletion, a late update after a deletion, an out of order delivery, a repeat, a failing fetch followed by a retry, and that no email, name, address or phone reaches the document. No live Stripe account was used.

[^stripe-event-types]: Types of events (Stripe API reference, read 20 Nov 2026).
[^stripe-customer-object]: The Customer object (Stripe API reference, read 20 Nov 2026).
[^stripe-tax-id]: The Tax ID object (Stripe API reference, read 20 Nov 2026).
[^stripe-tax-id-list]: List all customer tax IDs (Stripe API reference, read 20 Nov 2026).
