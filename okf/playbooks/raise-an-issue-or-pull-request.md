---
type: Playbook
title: Raise an issue or a pull request
description: What an issue or pull request must contain, and which checks must pass before review.
status: draft
generated: { by: process:documentation, at: "2026-11-19T20:00:00Z" }
stale_after: "2027-02-19T00:00:00Z"
tags: [contributing]
---
# Raise an issue or a pull request

ISSUES: say what you expected, what happened, the version and the exact command. Never paste secrets, card numbers, customer data or full webhook payloads; use test mode identifiers only.

PULL REQUESTS: the body follows `.github/pull_request_template.md`, and the rules for it are in the standards block of `AGENTS.md`. Check the body with `node scripts/standards-check.mjs pr <body-file>` before you open it.

Also: list every public document you relied on (address and date read) in `docs/SOURCES.md`; update the matching page of this guide when behaviour changes ([Update this bundle](/playbooks/update-this-bundle.md)); no internal notes, labels or names anywhere.

BEFORE YOU OPEN IT: `npm run ci`, then `node scripts/standards-check.mjs commits origin/main..HEAD` and `node scripts/standards-check.mjs pr <body-file>`.

MERGING: check the squash text with `node scripts/standards-check.mjs squash <title-file> <body-file>`.

Expected result: every command prints `0 violation(s)` or exits 0.
