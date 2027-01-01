---
type: Reference
title: Backfill
description: How a job recovers Stripe events that were never delivered, why running it twice is safe, its limits, and what is not verified.
status: draft
generated: { by: process:documentation, at: "2026-11-19T23:30:00Z" }
stale_after: "2027-02-19T00:00:00Z"
sources:
  - id: stripe-undelivered
    resource: https://docs.stripe.com/webhooks/process-undelivered-events
    title: Manage webhook endpoints, process undelivered events (Stripe documentation)
  - id: stripe-events-list
    resource: https://docs.stripe.com/api/events/list
    title: List all events (Stripe API reference)
  - id: stripe-webhooks
    resource: https://docs.stripe.com/webhooks
    title: Receive Stripe events in your webhook endpoint
tags: [webhook, reliability]
---
# Backfill

A missed event stays missed unless something fetches it. Stripe retries an undelivered event for up to three days in live mode and three times over a few hours in a sandbox.[^stripe-webhooks] It keeps events for 30 days, and the Events API can list them, including only those that are still pending or failed every delivery attempt, with `delivery_success=false`.[^stripe-events-list] Stripe's own guidance is to list the backlog, process it, and guard against processing the same event twice.[^stripe-undelivered] That filter does not reliably hold an event made while an endpoint was disabled, deleted or not subscribed to its type: in a Stripe test account on 22 Dec 2026 such an event was not listed with a deleted or unsubscribed endpoint, and was listed in two of six tries with a disabled one. After an endpoint was off, was replaced, or had event types added, run with `undeliveredOnly: false` and let the record of processed events skip the rest.

## What the job does

`createBackfill({ events, process, types })` returns a function to run on demand or on a schedule.

1. It asks the Events API for events of the given types, created in the last 30 days (less one hour, so the request does not sit on the edge of what Stripe holds), by default only undelivered ones, a page at a time, up to 100 per page. More than 20 types are split into several requests, because one request takes at most 20.
2. It pages through the whole backlog, up to the 30 day limit, because the API answers newest first and replaying an event does not change its delivery status. Only the last page, the one with the oldest events, is kept.
3. It then pages back towards the newest with `ending_before`, so it holds about one page for each group of 20 types and not the whole backlog. It runs each event from the oldest through the same processor the webhook uses (`createEventProcessor`): the handler does its work and the event is recorded once. An event that was recorded before is a duplicate and is left alone. A run stops after recording `maxEvents` events (default 1000); duplicates, refused events and failures do not count, so a later run reaches the rest. A run also stops after `maxFailures` failures in a row (default 100); a recorded or duplicate event starts that count again.
4. It returns counts, why listing stopped, and `last`: the last event it handled, in oldest-first order, before its first failure.

A run can be limited with `since` and `until` (seconds), which become `created[gte]` and `created[lte]` of the request, and `since` cannot reach back past the 30 days.[^stripe-events-list] Passing the `last` of one run as `resumeAfter` to the next starts the request at that event's second and leaves out only that event, so a run does not page again through the days before it. The other events of that second are listed again and the event record answers the ones handled before as duplicates, because Stripe gives no order inside a second. A failed event stops `last` from moving, so it is tried again.

An event that is not in the mode of the events client, or an object that is not a usable event, is refused. A handler or store failure counts as failed, records nothing for that event, and the run goes on until the failure limit; the next run tries it again. If at least `maxFailures` of the oldest events always fail, every run stops there and the newer events wait until the cause is fixed or the limit is raised. A run lists the whole backlog but holds only a page of events for each batch of 20 event types, so the function that runs it needs time for the largest backlog and memory for one page. A failure of the Events API itself rejects with the fixed message `events_list_failed`, never Stripe's text.

A run can be given `timeBudgetMs`. It is checked before each request to Stripe and before each event, and when it is used up the run stops with `stopped: 'time_limit'` and returns its counts and `last` as usual. If it runs out while the run is still paging to its oldest event, nothing is handled and no position is stored, so the next run starts from the same place. The scheduled run of the function kit passes 480 seconds.

## Why running it twice is safe

Every event goes through the event record first. The webhook handler and the backfill share it, so an event delivered late by Stripe after a replay, or replayed after it was delivered, does its work once. The handlers also fetch the current state of the object and keep newer state, so the order of replays does not matter much.

## What is not covered

* Events older than 30 days cannot be listed; they are lost for this job.
* The processor does not verify a signature: the events come from the Events API with the configured key, not from a request. `createStripeEventsApi` takes a secret or restricted key of test or live mode and refuses anything else.
* No event is deleted or changed at Stripe, and nothing is resent.

## Verified and not verified

Verified with a fake Events API: paging, the delivery filter, the 30 day limit, the most-events limit, splitting types, oldest first, duplicates, refused events, failures and a failing API. Verified on the Firestore emulator: three missed events recovered into the real stores, and a second run changing no document. Not verified against the real Events API or a real Stripe sandbox, or run from a scheduled function.

[^stripe-undelivered]: Manage webhook endpoints, process undelivered events (Stripe documentation, read 19 Nov 2026).
[^stripe-events-list]: List all events (Stripe API reference, read 19 Nov 2026).
[^stripe-webhooks]: Receive Stripe events in your webhook endpoint (Stripe documentation, read 19 Nov 2026).
