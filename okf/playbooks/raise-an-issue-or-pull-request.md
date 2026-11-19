---
type: Playbook
title: Raise an issue or a pull request
description: What an issue or pull request must contain, and which gates must pass before review.
status: draft
generated: { by: lab_agent/slice-0, at: "2026-11-19T12:00:00Z" }
stale_after: "2027-02-19T00:00:00Z"
tags: [contributing]
---
# Raise an issue or a pull request

Issues: say what you expected, what happened, the version, and the exact command. Never paste secrets, card numbers, customer data or full webhook payloads; use test mode identifiers only.

Pull requests: one change per request. State what changed, what you ran (with the pass counts) and what you did not test. List every public document you relied on, with its address and the date you read it. Update the matching page of this bundle when behaviour changes ([Update this bundle](/playbooks/update-this-bundle.md)). State that the change is your own work and follows [Clean room provenance](/concepts/clean-room-provenance.md).

Gates that must pass before review: `npm run lint`, `npm run typecheck`, `npm test`, `npm run okf:check`, plus the other gates in the CI workflow.
