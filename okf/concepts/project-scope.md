---
type: Reference
title: Project scope
description: What the kit is meant to be, and what the repository holds.
status: draft
generated: { by: process:documentation, at: "2026-11-21T12:00:00Z" }
stale_after: "2027-02-19T00:00:00Z"
sources:
  - id: firebase-migrate
    resource: https://firebase.google.com/docs/extensions/users/migrate
    title: Migrate Firebase Extensions to function kits
tags: [scope]
---
# Project scope

The kit is meant to be a function kit: standard Cloud Functions for Firebase (2nd gen) code that is installed into a developer's own codebase and published on npm.[^firebase-migrate]

The repository holds a webhook handler, a checkout session function, a test-mode key guard, the build and quality checks, and this bundle. The functions are the code an app wires into its own Cloud Functions; the repository deploys nothing. Tests use fakes and the Firestore emulator. Two manual procedures use Stripe's test mode: the webhook handler can be checked with real signed test events by following `docs/smoke-test.md`, and the checkout function against the test sandbox with `scripts/smoke-checkout.mjs` (see [Checkout session](/concepts/checkout-session.md)).

[^firebase-migrate]: Migrate Firebase Extensions to function kits (Firebase documentation, read 19 Nov 2026).
