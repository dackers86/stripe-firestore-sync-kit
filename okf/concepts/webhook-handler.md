---
type: Reference
title: Webhook handler
description: How the webhook handler verifies a delivery, answers it, and keeps one record per event, and the rule that makes Stripe's retries safe.
status: draft
generated: { by: process:documentation, at: "2026-11-21T12:00:00Z" }
stale_after: "2027-02-19T00:00:00Z"
sources:
  - id: stripe-webhooks
    resource: https://docs.stripe.com/webhooks
    title: Receive Stripe events in your webhook endpoint
  - id: stripe-signature
    resource: https://docs.stripe.com/webhooks/signature
    title: Resolve webhook signature verification errors
  - id: firestore-ttl
    resource: https://firebase.google.com/docs/firestore/ttl
    title: Time to live overview (Firestore documentation)
  - id: firestore-transactions
    resource: https://firebase.google.com/docs/firestore/manage-data/transactions
    title: Transactions and batched writes (Firestore documentation)
  - id: stripe-webhook-versioning
    resource: https://docs.stripe.com/webhooks/versioning
    title: Webhook versioning (Stripe documentation)
  - id: stripe-webhooks-queue
    resource: https://docs.stripe.com/webhooks
    title: Receive Stripe events in your webhook endpoint (handle events asynchronously)
  - id: cloud-tasks-quotas
    resource: https://cloud.google.com/tasks/docs/quotas
    title: Cloud Tasks quotas and limits
  - id: cloud-tasks-create
    resource: https://cloud.google.com/tasks/docs/reference/rest/v2/projects.locations.queues.tasks/create
    title: Cloud Tasks REST reference, tasks.create
  - id: cloud-tasks-pitfalls
    resource: https://cloud.google.com/tasks/docs/common-pitfalls
    title: Cloud Tasks common pitfalls
  - id: firebase-task-functions
    resource: https://firebase.google.com/docs/functions/task-functions
    title: Enqueue functions with Cloud Tasks (Cloud Functions for Firebase documentation)
  - id: functions-config
    resource: https://firebase.google.com/docs/functions/config-env
    title: Configure your environment (Cloud Functions for Firebase documentation)
tags: [webhook, security, firestore]
---
# Webhook handler

The handler is a plain function: it takes a request (method, headers, the raw body) and returns a status and a small body. It uses only Node's standard library. A thin wrapper (below) lets it run as an HTTPS function. It has not been deployed or run in the Firebase runtime.

## Verification

The handler checks the signature on the raw body before it reads anything else.[^stripe-webhooks] The `Stripe-Signature` header holds a timestamp (`t`) and one or more `v1` signatures. The expected signature is an HMAC-SHA-256 of the timestamp, a dot and the unmodified body, keyed with the endpoint secret.[^stripe-webhooks]

* Every `v1` entry is compared in constant time; one match is enough, because a secret that was rolled sends two.[^stripe-webhooks]
* The `v0` entry and the unsigned debug entries (`secret`, `destination`, `payload`) are ignored. They never authenticate a request.[^stripe-signature]
* Only after a signature matches is the age checked. The default tolerance is five minutes; zero is refused because it would switch the check off.[^stripe-webhooks]
* The body must be the exact bytes received. A body that was parsed and written out again fails verification.[^stripe-signature]

## Answers

| Situation | Status | Code |
|---|---|---|
| Not a POST | 405 | `method_not_allowed` |
| Body over the limit (default 1 MiB) | 413 | `body_too_large` |
| Header missing or malformed | 400 | `missing_header`, `malformed_header` |
| Signature does not match | 400 | `no_match` |
| Genuine signature, too old or too far ahead | 400 | `stale` |
| Body is not a usable event | 400 | `invalid_body`, `invalid_event` |
| Live-mode event, test-mode wiring | 400 | `live_event_refused` |
| Test-mode event, live-mode wiring | 400 | `test_event_refused` |
| First delivery, recorded | 200 | `outcome` is `applied` or `skipped` |
| Repeat delivery | 200 | `duplicate` |
| The work or the store failed | 500 | `processing_failed` |

The mode is the mode of the key: the kit's handlers carry the mode of their Stripe client (`client.mode`), and the webhook handler, the processor, the worker and `composeHandlers` take it from them and throw a `TypeError` when two differ. `mode` sets it for handlers of the app and for the queued endpoint; without either it is test. An event is used only when `livemode` is exactly the boolean of that mode (`isModeObject`); a missing or malformed value is `invalid_event`.

Answers carry fixed codes only. Log lines carry fixed codes and, after the body was verified and checked, the Stripe event id and type; subscription sync also logs the Stripe subscription id. The secret, a signature, the body and personal data never appear.

## The endpoint API version

Each Stripe webhook endpoint has its own API version, and Stripe shapes the event payloads in that version.[^stripe-webhook-versioning] The kit's Stripe clients pin `STRIPE_API_VERSION` (`2026-12-16.endive`), and the handler expects events in that version (config `apiVersion`, default the pin). An event that carries a different `api_version` is still processed, because handlers read the object from Stripe at the pinned version and never use the event body. The mismatch is logged as `api_version_mismatch`, with the event id and type, the event's version when it has the shape of one, and the expected version. An event without an `api_version` is not reported.

An endpoint's version is chosen when it is created: the `api_version` parameter of the create call, or the Dashboard for the latest version. The update call does not list it. To move an endpoint to the pinned version, create a new endpoint with that version and the same events, send traffic to it, then disable the old one.[^stripe-webhook-versioning] Only snapshot events carry the version; thin events are unversioned.

## One record per event, and the retry rule

Each accepted event gets one record: id, type, time received, time it may be deleted, and whether it was applied or skipped (with the skip code, when a handler gave one). No event body is kept. The record and the work for the event succeed together or not at all. If the work fails, nothing is recorded and the handler answers 500, so Stripe delivers the event again and the work runs again. A repeat of an event that was recorded gets 200 and does no work. An event type with no handler is recorded as skipped.

A handler may answer `{ skipped: code }` when it deliberately did nothing, for example because an event carries no user id. The event is then recorded as skipped (it is not retried). The code is kept on the event record as `skipCode` and the log line carries it as `reason`. A code is lower case letters and underscores, at most 40 long; anything else is replaced by `invalid_reason`. An applied event, and an event type with no handler, has no `skipCode`. When several handlers share a type and all of them skip, the first code is kept.

The handler takes one handler per event type. When two parts of a kit need the same type, `composeHandlers(a, b)` joins their registries. For a shared type it runs each handler in order and the event is still recorded once. A handler that skips does not stop the others, and the event is recorded as skipped only when every handler skipped. A skip is never lost: when another handler applies the event, each skip code is logged as `handler_skipped` (with the code as `reason`, the event id and the type) while the record stays applied; when every handler skips, the record holds the first code as before and each further code is logged the same way. The queue worker logs them too, and a composed handler's answer carries them as `alsoSkipped`. If any handler fails, the others still run, then one error is thrown (the first that is not a wait, so a real fault is never hidden by a handler that only has to wait; if every failure is a wait, the first wait): nothing is recorded, the answer is 500 and Stripe delivers the event again, so every handler must be safe to run twice.

The record's `expiresAt` field is for a time-to-live policy; the in-memory store used in tests does not delete anything. The kit does not create the policy: see [Data model and retention](/concepts/data-model.md) for the command and the check.

### The Firestore store

`createFirestoreEventStore(db)` keeps the records in a Firestore collection (`stripeEvents` by default), one document per event id. The caller passes in a database it created with `firebase-admin`, which the package brings as a dependency; the library imports nothing from it. One call runs one transaction: it reads the event document, stops with "already recorded" when it exists, otherwise runs the work and then creates the document. A failure in the work or the commit records nothing, so the handler answers 500 and Stripe sends the event again.

* The transaction function may run more than once when a concurrent edit touches a document it read, and reads must come before writes, so the work must be safe to repeat. An error the work throws does not cause a rerun: the store ends the transaction with an error that has no code, so a retryable Firestore code on a handler error (for example 14) does not run the handlers again, and then rejects with the handler's own error.[^firestore-transactions]
* `expiresAt` is written as a date. A time-to-live policy on that field deletes expired documents, typically within 24 hours of the time; expired documents can still be read until then.[^firestore-ttl]
* The document holds the type, the time received, the outcome and `expiresAt`, and `skipCode` on a skipped event whose handler gave a code; never the event body. A queued record whose replay failed also holds `replayFailures` (a whole number) and `replayLastError` (an error class or a fixed code, never message text or an id); both are optional, and a record without them has no failures. The replay also counts each event it puts back on the queue as `replayAttempts`; the time of the last one is kept as `replayLastAt`, and a record is replayed again only 1, 2, 4, 8 and then 24 hours after its last replay; a record still `queued` after 5 of them is given up by the first run that finds it due (logged once as `replay_given_up`, and no longer listed), and a run in which at least 5 records at the limit are most of those listed gives none up and logs `replay_give_up_held`, so a handler that always fails cannot hold back newer records. A handler that throws `EventWaitError` (the refund and dispute flag handlers do, while the payment or invoice document is not written yet) is not failing: the worker logs `event_waiting` and marks the record (`replayWaitingAt`), and the replay then puts it back on the queue about once an hour without counting `replayAttempts`, so waiting for a document cannot use up the replays before the handler's own one-week rule applies. A later replay that fails for another reason is counted again. A run lists the records that are not waiting first, oldest first, and then the waiting ones, the one replayed longest ago first, so many waiting records cannot keep newer records out of every run, and each of them still comes round; the check for a held run compares the records at the limit with the listed records that are not waiting.

Verified with a small fake of the Firestore transaction behaviour: first delivery, repeat, failing work, failing commit, a competing writer and two deliveries at the same time. Also verified with the Firestore emulator (see [Run the tests](/playbooks/run-the-tests.md)): the store accepts the real `firebase-admin` database, records the event once, stores `expiresAt` as a Firestore timestamp, records nothing when the work fails, and records one document when two deliveries arrive together (the work may run twice then, so it must be safe to repeat). The emulator tests also check that `skipCode` is stored on a skipped record, is absent on an applied one, and is kept for a skip through the webhook handler. Not verified against a real Firestore database, and the time-to-live policy has not been created anywhere.

## Processing from a queue

Stripe asks an endpoint to return a 2xx before any complex logic and to process events with an asynchronous queue.[^stripe-webhooks-queue] The kit has an optional queued flow for handlers that are slow. It is off unless it is wired in, and the inline handler above is unchanged.

* `createQueuedWebhookHandler({ endpointSecret, ledger, queue })` runs the same checks as the inline handler (method, size, signature, age, event shape, mode), records the event as `queued` once in the ledger, puts one job on the queue and answers 200 at once. No handler runs, no Stripe call is made and nothing is written except the record. A first delivery answers `queued: true`. A repeat of an event whose job has not finished puts the job on the queue again (the first enqueue may have been lost) and answers `duplicate: true, queued: true`; a repeat of a finished event enqueues nothing. If the ledger or the queue fails the answer is 500 (`processing_failed` or `enqueue_failed`) and Stripe delivers the event again.
* `createEventWorker({ ledger, handlers })` takes one job from the queue, runs the handler for its event type and moves the record from `queued` to `applied` or `skipped` (with the skip code a handler gave). A finished event is left alone. A job that is not a usable test-mode event is dropped (`invalid_job`). If the handler or the ledger fails the worker throws `processing_failed` and the record stays `queued`, so the queue's retry runs the job again and there is never a second record. Handlers must be safe to run again, and two runs of one job at the same time are possible: the first to finish completes the record.
* The ledger (`createFirestoreEventLedger`, `createMemoryEventLedger`) is the two-step record: `reserve` creates it as `queued`, `complete` moves it to its outcome, and `findQueued` lists records still `queued` for the replay. It uses the same collection and fields as the inline event store (`stripeEvents`, with the outcome `queued` until the job has finished), so the time-to-live policy covers it, and it never holds the event body. Use either the inline store or the ledger for one collection, not both.
* The queue is yours: it needs one operation, `enqueue(job)`, which must accept the same event more than once, deliver a job again after the worker threw, and resolve only when the job is safely queued. The job carries the verified event, so the event body passes through the queue (the ledger keeps none). `createMemoryEventQueue` is for tests. Firebase's Cloud Tasks integration can serve as the queue: `onTaskDispatched` runs the worker and `getFunctions().taskQueue(...).enqueue(...)` is the enqueue.[^firebase-task-functions] Google's pages give two sizes for a task: "Maximum task size 1 MiB" on the quotas page and "The maximum task size is 100KB" on the page for creating a task, which conflict; the smaller figure is the safe one for a job that carries an event.[^cloud-tasks-quotas][^cloud-tasks-create] Adding a task with the same name as a recently deleted task is rejected, and that deduplication lasts "up to 24 hours" after the task is deleted.[^cloud-tasks-quotas]

Two limits to know:

* **Handler effects are at least once.** The worker runs the handler and then completes the record. If the worker crashes after the handler has finished and before the record is completed, the record stays `queued` and the retry runs the handler again, so a handler's effects can happen twice. Cloud Tasks itself "aims for a strict exactly once" but "a non-zero number of duplicate executions do occur", and Google says to make sure the app handles duplicate executions gracefully.[^cloud-tasks-pitfalls] Every handler in the kit writes the state that Stripe reports now and is safe to run again; a handler of your own must be too.
* **A job that the queue loses after the endpoint answered 200 is not redelivered.** If the enqueue itself fails, the endpoint answers 500, the record stays `queued`, and Stripe's repeat delivery enqueues the job. Once the endpoint has answered 200 Stripe does not deliver the event again, so a queue that drops the job leaves the record `queued` for good. The queue must therefore be durable. `createQueuedEventReplay({ ledger, queue, events })`, run on a schedule, is the repair: it asks the ledger for records still `queued` that were received longer ago than `minAgeMinutes` (default 60; set it longer than the queue's retries can take, since the queue's retry settings (`retryConfig`, such as `maxAttempts`) limit how often a task is tried[^firebase-task-functions]), at most `maxEvents` (default 100) a run, oldest first. For each it reads the record again and leaves a finished one alone, fetches the event from Stripe's Events API by id (`events.retrieve`; Stripe holds events for 30 days), refuses an event whose mode, id or type differs from the record, and puts the same job on the queue that the endpoint enqueues, so the worker completes the record. A record Stripe no longer has stays `queued` (`replay_unavailable`). The Firestore ledger's `findQueued` reads the `queued` documents 1,000 at a time in document id order with one equality filter, until it has read them all, so it needs no composite index, and it answers the oldest ones that are old enough. A replay that cannot succeed by waiting (`replay_unavailable`, or an event with another id or type) is counted on the record (`replayFailures`, `replayLastError`) through `recordReplayFailure`; a failed fetch or enqueue and an event of the other mode are not counted. After `REPLAY_FAILURE_LIMIT` (5) such failures `findQueued` leaves the record out, the replay logs `replay_given_up` once, and the record stays `queued` until an operator clears its two fields or deletes it. A ledger without `recordReplayFailure` never gives a record up.

Tested with a fake queue and a fake ledger, and the ledger on the Firestore emulator. A slow handler does not delay the answer, a failed run is retried with one record, an enqueue that failed (answered 500) is repaired by Stripe's repeat, and the same refusals as the inline endpoint. Not verified: a real queue and a real Cloud Tasks queue.

## One processing step, shared

After a delivery is verified, the handler calls `processEvent`: run the handler for the event and record it once. The same step is exported as `createEventProcessor`, so a replay of a missed event takes exactly the path a delivery takes (see [Backfill](/concepts/backfill.md)). It verifies nothing: the caller must hold an event that came from Stripe.

## The function wrapper

`createWebhookFunction(options)` returns a function with the shape of an HTTPS function handler: it reads the method, the headers and `rawBody` from the request and writes a status and a JSON body to the response. It adds nothing between requests.

* The raw body goes to the handler unchanged. A request with no `rawBody` is refused with 400 `missing_raw_body`: the wrapper never builds a body from a parsed one, because that would not verify the bytes Stripe signed.
* The endpoint secret can be given as a function and is read when a request arrives. A secret parameter has no value while the function is configured, and only a function that lists the secret can read it.[^functions-config] The wrapper does not read `process.env` or any file for it.
* A secret that cannot be read, or is not a signing secret, answers 500 `misconfigured`. The answer and the log never contain the secret.

Verified with a fake request and response: raw bytes with odd spacing, a parsed body, a bad signature, repeat deliveries, a non-POST and the two secret failures. Not verified in the Firebase runtime or the emulator. The pages read for the secret rules do not describe the raw body property, so that `rawBody` is set by the runtime is not checked here.

## Real Stripe test events

`docs/smoke-test.md` is the procedure: real, signed test events forwarded by the Stripe CLI to the built handler with the in-memory store. A pass answers every real event `200 applied`, which shows that the whole `whsec_` string, prefix included, is the HMAC key. The procedure does not cover the Firestore store, Stripe retries or reordering, or the event types its trigger commands do not produce.

## Mode of events

The mode comes from the key. With a test key, a signed event with `livemode` true is refused, and only test-mode events reach a handler; with a live key, the same holds for live-mode events. The development rule for this repository stays test mode only: see [Test mode only](/concepts/test-mode-only.md).

[^stripe-webhooks]: Receive Stripe events in your webhook endpoint (Stripe documentation, read 19 Nov 2026).
[^stripe-signature]: Resolve webhook signature verification errors (Stripe documentation, read 19 Nov 2026).
[^firestore-ttl]: Time to live overview (Firestore documentation, read 19 Nov 2026).
[^firestore-transactions]: Transactions and batched writes (Firestore documentation, read 19 Nov 2026).
[^functions-config]: Configure your environment (Cloud Functions for Firebase documentation, read 19 Nov 2026).
[^stripe-webhook-versioning]: Webhook versioning (Stripe documentation, read 20 Nov 2026).
[^stripe-webhooks-queue]: Receive Stripe events in your webhook endpoint (Stripe documentation, read 20 Nov 2026).
[^firebase-task-functions]: Enqueue functions with Cloud Tasks (Cloud Functions for Firebase documentation, read 20 Nov 2026).
[^cloud-tasks-quotas]: Cloud Tasks quotas and limits (Google Cloud documentation, read 20 Nov 2026).
[^cloud-tasks-create]: Cloud Tasks REST reference, tasks.create (Google Cloud documentation, read 20 Nov 2026).
[^cloud-tasks-pitfalls]: Cloud Tasks common pitfalls (Google Cloud documentation, read 20 Nov 2026).
