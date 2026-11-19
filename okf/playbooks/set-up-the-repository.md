---
type: Playbook
title: Set up the repository
description: Clone the repository, install dependencies and confirm the gates pass before you change anything.
status: draft
generated: { by: lab_agent/slice-0, at: "2026-11-19T12:00:00Z" }
stale_after: "2027-02-19T00:00:00Z"
tags: [setup]
---
# Set up the repository

1. Use the Node version named in the `engines` field of `package.json`.
2. Clone the repository and install exactly what the lock file records: `npm ci`.
3. Run the gates: `npm run lint`, `npm run typecheck`, `npm test` and `npm run okf:check`. All four must pass on a fresh clone. If one does not, raise an issue before you change code.
4. Read [Test mode only](/concepts/test-mode-only.md) and [Clean room provenance](/concepts/clean-room-provenance.md) before you write anything.

Do not put keys in files. Secrets for local work come from your own environment, and only test mode values are ever used.

Expected result: every command above exits 0.
