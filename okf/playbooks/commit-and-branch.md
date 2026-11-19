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

1. Start from an up to date main and make a short branch: `username/short-name` (at most three words, dashes). Check it: `node scripts/standards-check.mjs branch "$(git branch --show-current)"`.
2. Work in small steps. A commit is ONE logical change with its tests and docs, and it builds and passes on its own. A code change and its test change go in the same commit. Never mix unrelated changes in a commit.
3. Write the message as `type(scope): summary`: imperative, lower case, no full stop, at most 72 characters; the body says why. Types: feat, fix, docs, refactor, test, ci, chore, style, perf, build, revert. Check it: `node scripts/standards-check.mjs commit "<message>"`.
4. Do not commit work in progress: no wip, fixup or placeholder commits. If a change needs a follow up fix before review, fold the fix into the commit it belongs to.
5. Before you open a pull request: `node scripts/standards-check.mjs commits origin/main..HEAD`. If the range is large (many commits or files), split the work into several pull requests, one coherent change each.
6. Never write internal notes, labels, names from internal chat, internal paths or tool names in a commit message or branch name.

Expected result: `0 violation(s)` from each command. The checks use file and line counts as a size heuristic: a clean result does not prove a commit is atomic, so read your own diff.
