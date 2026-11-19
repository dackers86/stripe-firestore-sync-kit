---
type: Playbook
title: Run the tests
description: What the test commands do, which mode they run in, and what must never be run.
status: draft
generated: { by: process:documentation, at: "2026-11-19T12:00:00Z" }
stale_after: "2027-02-19T00:00:00Z"
tags: [tests]
---
# Run the tests

* `npm test` runs the unit tests. They use fixtures only and need no network and no key.
* Integration tests use the Firebase emulators and signed test fixtures. They are added with the first function; this page is updated in the same pull request.
* `npm run lint` and `npm run typecheck` must also pass; CI runs all of them.

Never run anything against a live Stripe account, never use a live key, and never deploy from a test run. See [Test mode only](/concepts/test-mode-only.md).

Expected result: all commands exit 0 and print their pass counts. A pull request states the counts it saw.
