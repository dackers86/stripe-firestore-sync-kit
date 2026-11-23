---
type: Playbook
title: Update this bundle
description: How to edit a page, keep its trust and freshness fields honest, and run the bundle gate.
status: draft
generated: { by: process:documentation, at: "2026-11-21T12:00:00Z" }
stale_after: "2027-02-19T00:00:00Z"
tags: [bundle]
---
# Update this bundle

1. Edit the page. Keep links as paths with a leading slash, such as `/concepts/test-mode-only.md`, so older and newer OKF readers resolve them the same way.
2. If the content changed in a meaningful way, set `generated` to who made the change and when. A trivial edit (spelling, whitespace) does not change it.
3. Never add a `verified` entry for a person who did not read the new text. Only a human adds `human:<id>`; an agent may add a `process:` or `<producer>/<version>` entry for an automated check.
4. Move `stale_after` forward only after the content has been checked against its sources again.
5. Run `npm run okf:check`. It fails on missing fields, bad timestamps, links that do not resolve, stale pages and commands that `package.json` does not define.

Expected result: `0 errors`.

## Renewal

Every page carries a `stale_after` date. It does not renew itself: a person (or an agent for them) reads the page against its sources again and moves the date.

- **Owner.** The repository owner decides when the dates move; an agent may do the reading and the edit.
- **In a pull request** `npm run okf:check` only warns: `RENEWAL DUE` from 30 days before a page's date, and `STALE` after it. A date never blocks an unrelated change.
- **On the schedule** `npm run okf:check:stale` fails on a stale page (it is the same check with `--fail-on-stale`), so a page that nobody renewed is found within a week. The workflow step that runs it is added by the repository owner.
- **Step.** Read the page against its sources, fix what changed, set `generated`, move `stale_after` about a year ahead and run `npm run okf:check`. A page that was not read keeps its old date.
