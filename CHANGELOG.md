# Changelog

Notable changes to this repository, newest first. The kit has no release yet, so everything is listed as unreleased.

## Unreleased

- Webhook handler: verifies the signature on the raw body, keeps one record per event and answers repeats with 200.
- Checkout session function: creates a Stripe Checkout session in test mode.
- A refusal of any live-mode key or event.
- Repository checks: lint, formatting, types, tests, knowledge bundle, secret scan, licence check and a standards check for commits, branches and pull request text.
