---
type: Playbook
title: Update this bundle
description: How to edit a page, keep its trust and freshness fields honest, and run the bundle gate.
status: draft
generated: { by: process:documentation, at: "2026-11-19T12:00:00Z" }
stale_after: "2027-02-19T00:00:00Z"
tags: [bundle]
---
# Update this bundle

1. Edit the page. Keep links as paths with a leading slash, such as `/concepts/test-mode-only.md`, so older and newer OKF readers resolve them the same way.
2. If the content changed in a meaningful way, set `generated` to who made the change and when. A trivial edit (spelling, whitespace) does not change it.
3. Never add a `verified` entry for a person who did not read the new text. Only a human adds `human:<id>`; an agent may add a `process:` or `<producer>/<version>` entry for an automated check.
4. Move `stale_after` forward only after the content has been checked against its sources again.
5. Add a dated line to `log.md`, newest first.
6. Run `npm run okf:check`. It fails on missing fields, bad timestamps, links that do not resolve, stale pages and commands that `package.json` does not define.

Expected result: `0 errors`.
