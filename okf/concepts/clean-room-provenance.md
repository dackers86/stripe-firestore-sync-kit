---
type: Policy
title: Clean room provenance
description: What this kit may be written from, and what every change must state.
status: draft
generated: { by: lab_agent/slice-0, at: "2026-11-19T12:00:00Z" }
stale_after: "2027-02-19T00:00:00Z"
tags: [provenance]
---
# Clean room provenance

The kit is written fresh from public documentation and the maintainers' own design. Allowed sources: Stripe's public API and SDK documentation, the public Firebase documentation for Cloud Functions, Firestore and function kits, and generic public patterns such as signature verification and idempotency keys, each cited to its public page.

Not allowed: code, tests, documentation, file structure, names or wording copied or closely adapted from any other payment integration project, including local copies and forks.

Every pull request lists the public documents it used (address and date read) and states that the work is the contributor's own. A reviewer checks this before merge.

The kit is not affiliated with or endorsed by Stripe. It does not use Stripe's logo or the word "official".
