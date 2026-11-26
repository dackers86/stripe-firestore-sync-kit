---
type: Policy
title: Test mode only
description: The kit is developed and tested with test mode keys, emulators and signed fixtures only.
status: draft
generated: { by: process:documentation, at: "2026-11-21T12:00:00Z" }
stale_after: "2027-02-19T00:00:00Z"
tags: [safety]
---
# Test mode only

* Only Stripe test mode keys are ever used. A live key is a defect, wherever it appears.
* Tests run against the Firebase emulators and signed test fixtures, with no deployment and no billing account.
* No real card data, customer data or secrets are stored in the repository, its tests, its logs or its issues.
* The kit's Stripe clients accept secret and restricted keys of either mode and refuse anything else (`assertStripeApiKey`); events and objects are used only in the mode of the key, and so are the answers of the Checkout, portal, price check and payment sheet functions. The repository's integration tests accept a test-mode secret key only (`assertTestModeKey`).

Related: [Raise an issue or a pull request](/playbooks/raise-an-issue-or-pull-request.md).
