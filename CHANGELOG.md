# Changelog

Notable changes to this repository, newest first. The kit has no release yet, so every change is listed under Unreleased. Every part that needs Stripe works in test mode only: a live key, a live-mode event or a live-mode object is refused.

## [Unreleased]

### Added

- Webhook handler: verifies the signature on the raw body, keeps one record per event and answers repeats with 200.
- Function wrapper for the webhook handler, and a Firestore event store with one document per event.
- Event records carry an `expiresAt` date and the skip code of a skipped event; a script prints the time-to-live policy command and checks whether the policy is active.
- The handler logs an event whose `api_version` differs from the pinned Stripe API version.
- `composeHandlers` joins handler sets that need the same event type.
- Optional queued webhook flow: the endpoint records an event as `queued`, puts a job on a queue the app provides and answers 200 at once; a worker runs the handler and a failed run is retried without a second record.
- Event handlers for payment intents (succeeded, payment failed, canceled), Checkout sessions (completed, async payment succeeded and failed, expired), charges and disputes (refunded, dispute created, updated and closed), subscriptions, invoices, customers, products and prices, and entitlement summaries.
- Checkout session function: creates a hosted Stripe Checkout session for a signed-in user and an allowlisted price, with success and cancel urls from allowlists.
- Optional catalogue lookup: a price that is not on the allowlist can be sold when the synced catalogue lists it as active.
- Optional per-price Checkout options: `customerCreation`, `automaticTax`, `allowPromotionCodes`, `billingAddressCollection` and `saveAddressToCustomer`, all off unless set.
- Optional tax ID collection for Checkout sessions, set in the configuration only.
- Billing portal session function: creates a Stripe billing portal session for the signed-in user's own customer and returns only the url.
- Customer mapping from a Firebase user to a Stripe customer, kept in Firestore and closed to clients.
- Optional Auth user-created handler: creates the Stripe customer when a user is created.
- Optional Auth user-deleted handler: removes the user's customer mapping and nothing else.
- Optional customer records: `customer.*` and customer tax ID events keep the user id, tax-exempt setting, deleted flag and tax ID type and verification status, never the tax ID value.
- One-off payments: the PaymentIntent is fetched from Stripe again and stored, in an order-safe and repeat-safe way.
- Refund and dispute events set flags on a payment, and dispute events record the dispute status.
- Delayed payment methods and expired Checkout sessions are recorded.
- Subscription sync: the subscription is fetched from Stripe again on subscription and invoice events and its state is stored, keeping newer state and cancellations; an optional hook runs after each write.
- Subscription paused, resumed and trial-ending events are handled.
- Invoice handlers store invoices on paid, payment failed, finalized, voided, uncollectible, payment action required and upcoming events; an upcoming invoice is stored as a preview under its own document.
- Optional custom claim hook: a subscription in an active status sets one Firebase custom claim, and an inactive one clears it.
- Optional entitlement store: the active entitlements of a customer are stored as lookup keys per user.
- Optional product and price catalogue: events and a one-off sync write active products and prices to Firestore.
- `firestore.rules` ships with the package: a signed-in client may read its own payment, invoice, subscription and customer record documents and may write nothing.
- A data model page lists the collections the kit writes and how long event records are kept.
- Backfill job: recovers events that Stripe could not deliver from the last 30 days, through the same processing step as the webhook.
- Upstream watcher: reads public Stripe and Firebase release pages and opens an issue for each change that concerns the kit.
- Installation and configuration guide, with every parameter, its validation and its default, and uninstall and cleanup notes.
- Package contents check and an install check of the packed tarball, plus a check of every relative link in the packaged documents.
- Repository checks: lint, formatting, types, tests, knowledge bundle, secret scan, licence check, standards check for commits, branches and pull request text, and a check that fails when a tracked file is empty.
- Coverage gate and a health report that prints a Markdown table of test counts and coverage for a job summary.
- Tests run against the Firestore emulator for the stores, the sync, the rules and the ledger.

### Changed

- The coverage gate requires 90 percent on statements, branches, functions and lines, and a floor for each single file.
- The README is a product page; the feature details and operations notes are in `docs/features.md` and `docs/operations.md`.
- The documentation is timeless: dated smoke results are removed and the procedure is kept.

### Fixed

- The Auth user-deleted handler's identity import path is corrected and its delete check is tightened.
- Repository scripts run correctly when they are started through a symbolic link.
- The health report writes the README safely and keeps its line endings.
