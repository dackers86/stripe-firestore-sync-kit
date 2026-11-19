---
type: Policy
title: Test mode only
description: The kit is developed and tested with test mode keys, emulators and signed fixtures only.
status: draft
generated: { by: process:documentation, at: "2026-11-19T12:00:00Z" }
stale_after: "2027-02-19T00:00:00Z"
tags: [safety]
---
# Test mode only

* Only Stripe test mode keys are ever used. A live key is a defect, wherever it appears.
* Tests run against the Firebase emulators and signed test fixtures, with no deployment and no billing account.
* No real card data, customer data or secrets are stored in the repository, its tests, its logs or its issues.
* The kit is planned to refuse to start with a live key; that guard arrives with the first function, and this page is updated then.

Related: [Raise an issue or a pull request](/playbooks/raise-an-issue-or-pull-request.md).
