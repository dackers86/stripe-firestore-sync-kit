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

## Retention of event records

Each event record carries `expiresAt`: the time it was received plus `ttlDays`, stored as a Firestore timestamp. The default retention is **30 days**. The record is what makes a repeat delivery safe, so a delivery of the same event after the record was deleted is processed again; Stripe retries a live-mode event for up to three days and a sandbox event three times over a few hours,[^stripe-webhooks] and the backfill reads the last 30 days.

The kit writes the field but does not create the policy. Without a time-to-live policy on `expiresAt`, event records are kept for ever. Firestore deletes expired documents typically within 24 hours of the time; an expired document can still be read until then, and the deletes count towards delete costs.[^firestore-ttl] A policy takes ten minutes or more to become active, and a collection group has one time-to-live field.

Create the policy once per project and database, for the event collection group:

```
gcloud firestore fields ttls update expiresAt --collection-group=stripeEvents --enable-ttl --database='(default)' --project=<project id>
```

`node scripts/ttl-policy.mjs command --project <project id>` prints the same command. `node scripts/ttl-policy.mjs check --project <project id>` lists the policies with your own gcloud sign-in (one read-only call) and prints whether `expiresAt` has an active policy on the collection group. It exits 0 only for an active policy.

The check reads the `ttlConfig.state` of the field resource in the list that gcloud prints as JSON. The gcloud pages do not document that output, so the check is tested with a fake listing only and has not been run against a project.

[^firestore-ttl]: Time to live overview (Firestore documentation, read 20 Nov 2026).
[^stripe-webhooks]: Receive Stripe events in your webhook endpoint (Stripe documentation, automatic retries, read 20 Nov 2026).
