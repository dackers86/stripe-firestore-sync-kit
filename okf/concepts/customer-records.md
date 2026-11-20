---
type: Reference
title: Customer records
description: How the optional customer event handlers keep a small record per Stripe customer, what is kept and what is not.
status: draft
generated: { by: process:documentation, at: "2026-11-20T18:00:00Z" }
stale_after: "2027-02-20T00:00:00Z"
sources:
  - id: stripe-event-types
    resource: https://docs.stripe.com/api/events/types
    title: Types of events (Stripe API reference)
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

`firebaseUid`, `taxExempt` (`none`, `exempt` or `reverse`, or null), `deleted`, `created` (Stripe's time) and `observedAt` (when the kit started the fetch). The Customer object also carries an email, a name, a phone number, an address and other metadata;[^stripe-customer-object] none of them is read or stored.

## Order, repeats and deletion

- An earlier fetch never replaces a later one. A repeat delivery of one event is recorded once. Fields that other code sets on the document are kept.
- `customer.deleted` marks a stored record deleted, clears `taxExempt` and keeps the user id. A deleted customer is not brought back by a later `customer.updated`. A deleted customer the kit never stored has no user id to attach, so the event is skipped (`unknown_customer`).
- A failed fetch or write answers 500 with nothing recorded, so Stripe delivers the event again.

## Security rules

A signed-in client may read a record whose `firebaseUid` is its own user id and may write nothing. See [Security rules](/concepts/security-rules.md).

## What was verified

With a fake Stripe client and a fake Firestore, and, for the store and the rules, on the Firestore emulator: each event, a tax-exempt change, a deletion, a late update after a deletion, an out of order delivery, a repeat, a failing fetch followed by a retry, and that no email, name, address or phone reaches the document. No live Stripe account was used.

[^stripe-event-types]: Types of events (Stripe API reference, read 20 Nov 2026).
[^stripe-customer-object]: The Customer object (Stripe API reference, read 20 Nov 2026).
