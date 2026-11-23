# Changelog

Notable changes to this repository, newest first. The kit has no release yet, so everything is listed as unreleased. Every part that needs Stripe is in test mode only: a live key, a live-mode event or a live-mode object is refused.

## [Unreleased]

### Added

- Subscription payment sheet function for a mobile app: for a signed-in user it creates a subscription to an allowlisted recurring price with `payment_behavior` `default_incomplete` for the user's own customer and returns the client secret of the first payment (or of a setup intent when the price has a trial), an ephemeral key secret and the customer id. It grants no access; a subscription that is still waiting for a payment method is reused, a user who already has the subscription is refused, and a trial is given once per user and price through the trial store. A live key, price or object is refused.
- Optional client-readable price catalogue: a display collection with one document per active product (name, description, images, and the amount, currency and interval of its active per-unit prices), kept up to date by the catalogue handlers and the sync, with an opt-in rules file that lets clients read it and never write it. The private catalogue stays closed to clients. The catalogue now keeps each product's https image urls.
- Optional erasure function for a user's payment data: it removes the user's payments, invoices, Checkout sessions, subscriptions, unlinked subscriptions of the user's customers, entitlement, customer records, trial markers and customer mapping from Firestore and clears the kit's claim. It reads only the user id, is meant for the Auth user-deleted trigger or trusted server code, is idempotent, and rejects with the names of the failed steps so that a retry finishes the job. Deleting the Stripe customer is a separate option that is off by default; the documentation says that it cancels active subscriptions immediately and what Stripe does not say it keeps.
- Payment sheet function for a mobile app: for a signed-in user it creates or reuses the Stripe customer in the customer store, creates a payment intent for an allowlisted one-off price and an ephemeral key for that customer, and returns the payment intent client secret, the ephemeral key secret and the customer id, and nothing else. The amount and currency come from the Stripe price and the quantity from the config, never from the request; a price sold in subscription mode is refused with `price_not_supported`. A live key, a live-mode price or a live-mode object is refused, and no card data is handled or stored.
- `npm run doctor` checks that a project is ready to run the kit and prints one line per check: the Node version, the installed dependencies, the build, `firebase.json`, a Java runtime for the Firestore emulator, a test-mode Stripe key, a webhook signing secret, the emulator host and a built-in run of the quickstart handler. A failure prints one plain next step and the command exits with 1. It reads variable names and the shape of a value but never prints a value, and a live-mode key is refused. `--no-integration` skips the checks that only the integration run needs.
- Optional unlinked subscriptions: a subscription with no user id is kept (customer id, status and price ids, closed to clients) instead of being dropped, and it is attached to the user, with the claim recomputed, when its customer is created or updated with a user id or the app asks. The number kept is logged with the skip and exposed as a count. Records are removed only on attach and never expire unless you turn on a time-to-live policy on their `expiresAt` date; a link added with no customer event and no call to attach is not picked up until one happens.
- Webhook handler: verifies the signature on the raw body, keeps one record per event and answers repeats with 200. A function wrapper reads the signing secret when a request arrives.
- Event records live in Firestore, one document per event, with an `expiresAt` date and the skip code of a skipped event. A script prints the command that creates the time-to-live policy for them and checks whether the policy is active.
- The handler logs an event whose `api_version` differs from the pinned Stripe API version, and the features page says how to set the version on the endpoint.
- `composeHandlers` joins handler sets that need the same event type.
- Optional queued flow: the endpoint records an event as `queued`, puts a job on a queue the app provides and answers 200 at once; a worker runs the handler, and a failed run is retried without a second record. The ledger keeps no event body. A job that a queue loses after the 200 answer is not redelivered, and the kit has no sweep for it.
- Event types with a handler: payment intents (succeeded, payment failed, canceled), Checkout sessions (completed, async payment succeeded and failed, expired), charges and disputes (refunded, dispute created, updated and closed), subscriptions (created, updated, deleted, paused, resumed, trial will end), invoices (paid, payment failed, finalized, payment action required, voided, marked uncollectible, upcoming), customers (created, updated, deleted, tax ID created, updated and deleted), products and prices (created, updated, deleted) and entitlement summaries. Every other type is recorded as skipped and answered 200.
- Checkout session function: creates a hosted Stripe Checkout session for a signed-in user and a price on an allowlist, with success and cancel urls from allowlists. The mode comes from the allowlist and the user id goes into the metadata from the server.
- Optional catalogue lookup: a price that is not on the allowlist can be sold when the synced catalogue lists it as active.
- Optional per-price options: `customerCreation` (payment mode), `automaticTax`, `allowPromotionCodes`, `billingAddressCollection` and `saveAddressToCustomer`. They are off unless set, cannot come from the request, and an unknown option or value is refused when the config is defined.
- Optional tax ID collection for every session (`optional` or `if_supported`), set in the config only.
- Billing portal session function: creates a Stripe billing portal session for the signed-in user's own customer and returns only the url. The customer is read from the customer store and never created. The return url must be an exact entry of an allowlist, a user with no customer is refused with `no_customer`, and a live-mode session or a url that is not https is refused. An optional portal configuration id can be set in the config. The portal must be configured in the Stripe Dashboard first.
- The mapping from a Firebase user to a Stripe customer can be kept in Firestore. It is closed to clients, and the first customer recorded for a user wins.
- Optional Auth user-created handler: creates the Stripe customer when a user is created, with an idempotency key made from a hash of the user id, so a repeat delivery or a first checkout reuses the same customer. The Auth triggers are in Preview at Firebase.
- Optional Auth user-deleted handler: removes the user's customer mapping and nothing else. Deleting many users at once with the Admin SDK does not fire the trigger.
- Optional customer records: `customer.created`, `customer.updated` and `customer.deleted`, and the customer tax ID events, keep the user id, the tax-exempt setting, a deleted flag and the tax ID list (id, type and verification status, never the value) in `stripeCustomerRecords`. No email, name, address or phone is stored.
- One-off payments: the PaymentIntent is fetched from Stripe again and its state is written to `stripePayments`, in an order-safe and repeat-safe way. Refund and dispute events set flags on the payment, and dispute events record the dispute status.
- Delayed payment methods and expired Checkout sessions are recorded.
- Subscription sync: the subscription is fetched from Stripe again on subscription, invoice, paused, resumed and trial-ending events, and its status, prices, period end, cancel flag and trial end are stored, keeping newer state and a cancellation. An optional hook runs after each write.
- Invoices are stored with their status, amounts and a payment action flag; the next invoice of a subscription is stored as a preview under its own document.
- Optional custom claim: a subscription in an active status sets one Firebase custom claim on the user, and an inactive one clears it, within Firebase's 1000 byte limit.
- Optional entitlement store: the active entitlements of a customer are stored as lookup keys per user.
- Optional product and price catalogue: events and a one-off sync write the active products and prices to Firestore.
- `firestore.rules` ships with the package: a signed-in client may read its own payment, invoice, subscription and customer record documents and may write nothing. The event records, the customer mapping and every other collection are closed to clients.
- A data model page lists the collections the kit writes and how long event records are kept.
- Backfill job: recovers events that Stripe could not deliver from the last 30 days, through the same processing step as the webhook.
- A script reads Stripe's and Firebase's public release pages and opens an issue for each change that concerns the kit.
- Installation and configuration guide, with every parameter, its validation and its default, and uninstall and cleanup notes.
- Packaging: the package holds the built files, the Firestore rules, the installation guide and the pages it links to. Checks cover the package contents, an install of the packed tarball, and every relative link in the packaged documents.
- Repository checks: lint, formatting, types, tests, knowledge bundle, secret scan, licence check, standards check for commits, branches and pull request text, and a check that fails when a tracked file is empty.
- Coverage gate: the coverage run fails below 90 percent on statements, branches, functions and lines, and below 60 on any of them for a single file. It writes a JSON summary report and JUnit test results next to the other reports.
- Health report: `npm run health` reads the coverage summary and the JUnit results of a coverage run and prints a Markdown table of the test counts and the four coverage measures, for a job summary. It writes no file and prints no date or run time.
- Tests run against the Firestore emulator for the stores, the sync, the rules and the ledger.
- Changelog check: fails when the changelog does not have exactly one Unreleased heading.

### Changed

- The subscription claim is worked out from all of the user's stored subscriptions instead of the last one stored: it is set while any of them is in an entitled status, so an incomplete, expired or cancelled subscription no longer removes an entitlement that another subscription grants. The claims hook now needs the subscription store (`subscriptions`), the subscription documents keep Stripe's creation time, and the plan name comes from the most recently created entitled subscription. At most 100 subscriptions of a user are read; a user with more is left unchanged.
- The README is a product page: what the kit is, what it supports, install, a usage example and the quality gates with their thresholds. The feature details and the operations notes (security rules, recovering missed events, the upstream watcher, uninstalling) are in `docs/features.md` and `docs/operations.md`.
- The documentation is timeless: dated smoke results are removed and the procedure is kept.

### Fixed

- The Auth user-deleted handler's identity import path is corrected and its delete check is tightened.
- The scripts also run when started through a symbolic link.
- The health report writes the README safely and keeps its line endings.
