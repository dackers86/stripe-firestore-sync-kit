---
type: Playbook
title: Raise an issue or a pull request
description: What an issue or pull request must contain, and which gates must pass before review.
status: draft
generated: { by: process:documentation, at: "2026-11-19T12:00:00Z" }
stale_after: "2027-02-19T00:00:00Z"
tags: [contributing]
---
# Raise an issue or a pull request

Issues: say what you expected, what happened, the version, and the exact command. Never paste secrets, card numbers, customer data or full webhook payloads; use test mode identifiers only.

Pull requests: one change per request, kept small, and squash-merged. The title is a semantic commit line (`feat(checkout): add the checkout session function`). The description has three sections: Description (what changed and why), Acceptance criteria (tick one only when you have verified it) and Testing: the exact commands, three to six short bullets of what was checked in plain words, and one line on what was not tested, stated as a fact. Add an image or recording only where it helps. List every public document you relied on, with its address and the date, in `docs/SOURCES.md`. Update the matching page of this bundle when behaviour changes ([Update this bundle](/playbooks/update-this-bundle.md)). The title, the description and the commit messages describe only the system and the change.

Commits: small and atomic. One logical change each, with its tests and documentation, building and passing on its own, with one semantic message. No work-in-progress or fixup commits.

Gates that must pass before review: `npm run lint`, `npm run typecheck`, `npm test`, `npm run okf:check`, plus the other gates in the CI workflow.
