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

REVIEWING: read the three-dot diff, `git diff origin/main...HEAD`, for what the author changed. A two-dot diff, `git diff origin/main HEAD`, also shows every file that main gained since the branch started as deleted, and files the branch never touched look changed. A change that main already holds is still in the three-dot diff, but the merge applies nothing for it. To see what the merge itself produces, run `git diff origin/main $(git merge-tree --write-tree origin/main HEAD)`. A base behind main is not a reason to rebase; rebase only when the merge-tree check shows a conflict. In a test on a throwaway repository the merge-tree result matched exactly what a squash merge applied, while the two-dot diff did not.

REVIEWING RULES FOR TWO KINDS OF DEFECT. (1) A function that deletes or changes a record by an id it did not read from the caller's own mapping needs an ownership check and a test with two users showing that user B cannot affect user A. (2) A function that creates a money object (customer, subscription, payment, refund) needs a test that calls it twice, also at the same time, and shows that one object results.

MERGING: check the squash text with `node scripts/standards-check.mjs squash <title-file> <body-file>`.

Expected result: every command prints `0 violation(s)` or exits 0.
