---
type: Decision
title: Why a function kit
description: The kit is packaged as a function kit because Firebase Extensions are being shut down.
status: draft
generated: { by: process:documentation, at: "2026-11-19T12:00:00Z" }
stale_after: "2027-02-19T00:00:00Z"
sources:
  - id: firebase-migrate
    resource: https://firebase.google.com/docs/extensions/users/migrate
    title: Migrate Firebase Extensions to function kits
tags: [decision]
---
# Why a function kit

Firebase states that the Extensions service is deprecated and will shut down on 31 March 2027, and recommends moving to self-managed function kits.[^firebase-migrate] Function kits are standard 2nd gen Cloud Functions that a user installs into their own codebase, so they can be created, updated and debugged with the usual Firebase tools.

This page records the public reason for the packaging choice. It makes no claim about any other project's plans.

[^firebase-migrate]: Migrate Firebase Extensions to function kits (Firebase documentation, read 19 Nov 2026).
