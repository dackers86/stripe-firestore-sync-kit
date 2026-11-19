---
type: Reference
title: Webhook handler
description: How the webhook handler verifies a delivery, answers it, and keeps one record per event, and the rule that makes Stripe's retries safe.
status: draft
generated: { by: lead_developer_2/slice-1, at: "2026-11-19T17:45:00Z" }
stale_after: "2027-02-19T00:00:00Z"
sources:
  - id: stripe-webhooks
    resource: https://docs.stripe.com/webhooks
    title: Receive Stripe events in your webhook endpoint
  - id: stripe-signature
    resource: https://docs.stripe.com/webhooks/signature
    title: Resolve webhook signature verification errors
tags: [webhook, security]
---
# Webhook handler

The handler is a plain function: it takes a request (method, headers, the raw body) and returns a status and a small body. It uses only Node's standard library. Wiring it into a Cloud Function is a later slice.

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
| Live-mode event | 400 | `live_event_refused` |
| First delivery, recorded | 200 | `outcome` is `applied` or `skipped` |
| Repeat delivery | 200 | `duplicate` |
| The work or the store failed | 500 | `processing_failed` |

Answers and log lines carry fixed codes only. The event id and type appear in the log after the body was verified and checked; the secret, a signature and the body never do.

## One record per event, and the retry rule

Each accepted event gets one record: id, type, time received, time it may be deleted, and whether it was applied or skipped. No event body is kept. The record and the work for the event succeed together or not at all. If the work fails, nothing is recorded and the handler answers 500, so Stripe delivers the event again and the work runs again. A repeat of an event that was recorded gets 200 and does no work. An event type with no handler is recorded as skipped.

The record's `expiresAt` field is for a time-to-live policy on the real store; the in-memory store used in tests does not delete anything.

## Checked against real Stripe test events (one run)

On 19 Nov 2026 the handler verified five real, signed test events forwarded by the Stripe CLI, using the whole `whsec_` string, prefix included, as the HMAC key. The run used the in-memory store and only four of the seven handled event types. It does not cover the real Firestore store, Stripe retries or reordering, or the other three types; those wait for the emulator slice. See `docs/smoke-results-2026-11-19.md`. Do not describe the kit as verified against Stripe beyond that.

## Test mode only

A signed event with `livemode` true is refused. Only test-mode events reach a handler. See [Test mode only](/concepts/test-mode-only.md).

[^stripe-webhooks]: Receive Stripe events in your webhook endpoint (Stripe documentation, read 19 Nov 2026).
[^stripe-signature]: Resolve webhook signature verification errors (Stripe documentation, read 19 Nov 2026).
