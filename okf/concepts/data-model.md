---
type: Reference
title: Data model and retention
description: The Firestore collections the kit writes, which of them expire, and how long an event record is kept.
status: draft
generated: { by: process:documentation, at: "2026-11-20T14:00:00Z" }
stale_after: "2027-02-20T00:00:00Z"
sources:
  - id: firestore-ttl
    resource: https://firebase.google.com/docs/firestore/ttl
    title: Time to live overview (Firestore documentation)
  - id: stripe-webhooks
    resource: https://docs.stripe.com/webhooks
    title: Receive Stripe events in your webhook endpoint
tags: [firestore, retention]
---
# Data model and retention

Every collection name below is a default that the caller can change when the store is created. The kit never keeps a Stripe event body.

| Collection | One document per | Kept |
|---|---|---|
| `stripeEvents` | accepted webhook event (outcome `queued` until a queued event has finished) | `ttlDays` days (default 30, from 1 to 365), then deletable by the time-to-live policy |
| `stripeCustomers` | Firebase user | until deleted by the app; closed to clients |
| `stripeCustomerRecords` | Stripe customer | until deleted by the app; a client may read its own; created by a customer event (which also writes the tax ID list), never by a tax ID event alone |
| `stripeSubscriptions`, `stripePayments`, `stripeInvoices`, `stripeCheckoutSessions` | Stripe object | until deleted by the app |
| `stripeEntitlements`, `stripeProducts`, `stripePrices` | user, product or price | until deleted by the app |

## Fields and document ids

Each collection's document id and the fields it holds. The ids were checked against the store code on 26 Nov 2026 (for example, a customer mapping id is the SHA-256 of the Firebase user id, and an upcoming invoice is `upcoming_` plus the subscription id). The fields are the ones the store functions write.

| Collection (default name) | Document id | Holds | After uninstall |
|---|---|---|---|
| `stripeEvents` | the Stripe event id | type, time received, outcome, skip code, `expiresAt`; never the event body | kept; expired records are deleted only while the time-to-live policy is on |
| `stripeErasedUsers` | an HMAC of the user id under the key you pass in | flag erased or not, time of the last change; no user id | kept; it is what makes the handlers skip a late event of an erased user, so remove it only when you remove the rest |
| `stripeTrials` | a hash of the user id and the price id | user id, price id, whether the trial is claimed, the id of the claim, time of the last change | kept; deleting a record lets that user have that trial again |
| `stripeBackfillState` | `position` (one document) | the mode (`test` or `live`) of the key that wrote it, the id and creation second of the last event the scheduled backfill went through, when the current full pass began, whether it ended, and a count of runs stuck on a failing event; never an event body | kept; deleting it only makes the next scheduled run a full pass; so does a run with a key of the other mode |
| `stripeCustomers` | a hash of the Firebase user id | user id, Stripe customer id, time recorded | kept, except that the user-deleted handler removes the mapping of a deleted user |
| `stripeCustomerRecords` | the Stripe customer id | user id, tax-exempt setting, deleted flag, created time, time observed, and the tax ID list (id, type and verification status of each, with the time it was observed); no email, name, address, phone, tax ID value or verified name | kept |
| `stripeUnlinkedSubscriptions` | the subscription id | customer id, status, price ids, time observed, `expiresAt`, revision; no user id | kept until the subscription is attached to a user; `expiresAt` is a date for an optional time-to-live policy, and without one nothing expires |
| `stripeSubscriptions` | the subscription id | user id, customer id, status, price ids, items with quantities, pause of payment collection, period end, cancel flag, trial end, creation time, time synced, revision | kept |
| `stripePayments` | the payment intent id, or the Checkout Session id for an order with nothing to pay | status, amount, currency, user id, customer id, created time, time observed, failure code, revision, and the flags `refunded`, `fullyRefunded`, `disputed` and `amountRefunded`, and the dispute status with the time it was observed (`disputeStatus`, `disputeObservedAt`), and `refundRevision` and `disputeRevision` | kept |
| `stripeCheckoutSessions` | the Checkout session id | status (`expired` or `complete`), mode, user id, created and expiry times, time observed, revision | kept |
| `stripeInvoices` | the invoice id, or `upcoming_` plus the subscription id | status, amounts, currency, user id, customer id, subscription id, payment action flag, created time, time observed, revision, and the refund and dispute flags with their times and revisions when set | kept |
| `stripeEntitlements` | the Firebase user id | customer id, the active feature lookup keys, truncated flag, time observed, and a flag once the customer is deleted | kept |
| `stripeProducts`, `stripePrices` | the product or price id | name, description, image urls, active and deleted flags, default price id, created time, time observed (products); product id, active and deleted flags, currency, amount, type, interval and interval count, lookup key, created time, time observed (prices) | kept |
| `stripeCatalogueDisplay` (only if you turned on the client-readable catalogue) | the product id | name, description, image urls, default price id, and each shown price (id, amount, currency, type, interval and interval count) | kept; it is public to clients if you deployed the opt-in rules, so delete the documents by hand when you stop using the feature |

## Event types recorded as skipped

The kit records these credit note event types as intentionally skipped: `credit_note.created`, `credit_note.updated` and `credit_note.voided`. It keeps no record of a credit note, so each event is answered 200 and recorded and logged as skipped, and nothing is written. The test `test/credit-note-skipped-types.test.ts` (in the repository, not in the package) checks each one.

## Retention of event records

Each event record carries `expiresAt`: the time it was received plus `ttlDays`, stored as a Firestore timestamp. The default retention is **30 days**. The record is what makes a repeat delivery safe, so a delivery of the same event after the record was deleted is processed again; Stripe retries a live-mode event for up to three days and a sandbox event three times over a few hours,[^stripe-webhooks] and the backfill reads the last 30 days.

The kit writes the field but does not create the policy. Without a time-to-live policy on `expiresAt`, event records are kept for ever. Firestore deletes expired documents typically within 24 hours of the time; an expired document can still be read until then, and the deletes count towards delete costs.[^firestore-ttl] A policy takes ten minutes or more to become active, and a collection group has one time-to-live field.

Create the policy once per project and database, for the event collection group:

```
gcloud firestore fields ttls update expiresAt --collection-group=stripeEvents --enable-ttl --database='(default)' --project=<project id>
```

`node scripts/ttl-policy.mjs command --project <project id>` (in the repository, not in the package) prints the same command. `node scripts/ttl-policy.mjs check --project <project id>` lists the policies with your own gcloud sign-in (one read-only call) and prints whether `expiresAt` has an active policy on the collection group. It exits 0 only for an active policy.

The check reads the `ttlConfig.state` of the field resource in the list that gcloud prints as JSON. The gcloud pages do not document that output, so the check is tested with a fake listing only and has not been run against a project.

[^firestore-ttl]: Time to live overview (Firestore documentation, read 20 Nov 2026).
[^stripe-webhooks]: Receive Stripe events in your webhook endpoint (Stripe documentation, automatic retries, read 20 Nov 2026).
