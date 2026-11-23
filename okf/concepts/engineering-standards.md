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

These rules apply to every commit, branch and pull request. They are written once, in the standards block of `AGENTS.md`, and enforced by `scripts/standards-check.mjs` and `.github/pull_request_template.md`. This page does not restate them.

Check with `node scripts/standards-check.mjs` (commit, branch, pr, terms, secrets, squash, commits). The checks look for patterns: they cannot judge whether a change is right, and a clean result is not a review.

Not claimed: that every earlier commit or pull request in this repository follows these rules. They apply from the day they were adopted.

Related: [Commit and branch](/playbooks/commit-and-branch.md), [Raise an issue or a pull request](/playbooks/raise-an-issue-or-pull-request.md).
