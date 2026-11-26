# Function kit

Status: in development

The ready-made kit beside the library, described in [the design page](../docs/function-kit-design.md). It exports `stripeWebhook`, which handles subscriptions, invoices, payments, refund and dispute flags and entitlements, and the callable `createCheckoutSession` for a signed-in user; the portal function is not in it. The callable functions do no rate limiting and do not require App Check. Use separate Firebase projects for test and live: records do not store the mode, so one project must never hold both.

Run its tests from the repository root with `npm test`. The package is private, and the library it names as a dependency comes from this repository, so no install is run in this folder.
