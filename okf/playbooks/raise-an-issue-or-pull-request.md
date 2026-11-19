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

PULL REQUESTS: one small, reviewable change each (split large work). The body has three parts, in this order:
- `## Description`: what the pull request does, and why, in a few lines.
- `## Acceptance criteria`: a checkbox list (`- [ ] ...`) of items a reviewer can check. All are ticked before merge.
- `## Testing`: only notes a reviewer can use. The exact command to run it; 3 to 6 short plain statements of what was checked (for example "a valid request returns a checkout link"); one line saying what was not tested, as a fact; an image, recording or terminal capture only where it helps. For a documentation only change write "Not applicable: documentation only change." Do not write head hashes, floors, scan or script names, mutation counts or coverage numbers.

Also: list every public document you relied on (address and date read) in `docs/SOURCES.md`; update the matching page of this guide when behaviour changes ([Update this bundle](/playbooks/update-this-bundle.md)); no internal notes, labels or names anywhere.

BEFORE YOU OPEN IT: `npm run ci`, then `node scripts/standards-check.mjs commits origin/main..HEAD` and `node scripts/standards-check.mjs pr <body-file>`.

MERGING: a pull request is squash-merged when every acceptance criterion is ticked on verified facts and CI is green, so main gets one clean commit per pull request. Check the squash text with `node scripts/standards-check.mjs squash <title-file> <body-file>`.

Expected result: every command prints `0 violation(s)` or exits 0.
