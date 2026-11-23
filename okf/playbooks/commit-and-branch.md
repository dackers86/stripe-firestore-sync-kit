---
type: Playbook
title: Commit and branch
description: How to branch, make small atomic commits with semantic messages, and check them before a pull request.
status: draft
generated: { by: process:documentation, at: "2026-11-19T20:00:00Z" }
stale_after: "2027-02-19T00:00:00Z"
tags: [contributing, commits]
---
# Commit and branch

The rules are in the standards block of `AGENTS.md`; these are the steps and the commands that check them.

1. Start from an up to date main and make a short branch. Check it: `node scripts/standards-check.mjs branch "$(git branch --show-current)"`.
2. Work in small steps and commit each logical change with its tests and docs. Check each message: `node scripts/standards-check.mjs commit "<message>"`.
3. If a change needs a follow up fix before review, fold the fix into the commit it belongs to.
4. Before you open a pull request: `node scripts/standards-check.mjs commits origin/main..HEAD`. If the range is large, split the work into several pull requests.

Expected result: `0 violation(s)` from each command. The checks use file and line counts as a size heuristic: a clean result does not prove a commit is atomic, so read your own diff.
