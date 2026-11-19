---
type: Policy
title: Engineering standards
description: The rules every commit, branch and pull request follows, and the commands that check them.
status: draft
generated: { by: process:documentation, at: "2026-11-19T20:00:00Z" }
stale_after: "2027-02-19T00:00:00Z"
tags: [standards]
---
# Engineering standards

These rules apply to every change. The exact wording and commands are in `AGENTS.md` (the source of truth); this page explains them.

- COMMITS are semantic (`type(scope): summary`, imperative, lower case, at most 72 characters) and ATOMIC: one logical change with its tests and docs, building and passing on its own. A work in progress is not committed: no wip, fixup or placeholder commits.
- BRANCHES are named `username/short-name` or `feature-name/short-description`: lower case, dashes, at most three words per part. `main` is exempt.
- A PULL REQUEST is one small reviewable change with three parts: Description, Acceptance criteria (a checkbox list) and Testing (the command, 3 to 6 plain statements of what was checked, what was not tested; an image or recording only where it helps). Split large work into several pull requests.
- NOTHING INTERNAL goes on GitHub: no slice, sprint or ticket labels, no names of agents, teams or people from internal chat, no review or approval chatter, no internal paths, no tool or model names.
- MERGING: a pull request is squash-merged when every acceptance criterion is ticked on verified facts and CI is green;. Main gets one clean commit per pull request, with a conventional title and a body that says what changed and why.

Check with `node scripts/standards-check.mjs` (commit, branch, pr, terms, secrets, squash, commits). The checks look for patterns: they cannot judge whether a change is right, and a clean result is not a review.

Not claimed: that every earlier commit or pull request in this repository follows these rules. They apply from the day they were adopted.

Related: [Commit and branch](/playbooks/commit-and-branch.md), [Raise an issue or a pull request](/playbooks/raise-an-issue-or-pull-request.md).
