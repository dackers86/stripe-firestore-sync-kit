# Function kit

Status: in development

The ready-made kit beside the library, described in [the design page](../docs/function-kit-design.md). It exports one function, `stripeWebhook`, which handles subscriptions, invoices, payments, refund and dispute flags and entitlements; the Checkout and portal functions are not in it. Use separate Firebase projects for test and live: records do not store the mode, so one project must never hold both.

Run its tests from the repository root with `npm test`. The package is private, and the library it names as a dependency comes from this repository, so no install is run in this folder.
