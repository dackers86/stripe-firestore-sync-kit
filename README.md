# stripe-firestore-sync-kit

A Firebase function kit (an npm package that exports Cloud Functions factories) that keeps Stripe and Firestore in sync, in test mode only. The repository holds the webhook handler, the checkout session function, a test-mode key guard, and the build and quality checks.

Setup, every parameter and its default: [docs/installation-guide.md](docs/installation-guide.md).

**Status: work in progress.** Nothing here is published, supported or ready to use.

## Health

The table is made by `npm run health` from the last `npm run test:coverage` run (`npm run health -- --readme README.md --write` rewrites it between the two comments below; do not edit it by hand). The coverage run fails below 90 percent on all four measures.

<!-- health:start -->

| Measure              | Result                          | Target      |
| -------------------- | ------------------------------- | ----------- |
| Tests                | 817 passed, 0 failed, 0 skipped | none failed |
| Coverage: statements | 98.85%                          | 90% or more |
| Coverage: branches   | 96.87%                          | 90% or more |
| Coverage: functions  | 100.00%                         | 90% or more |
| Coverage: lines      | 99.92%                          | 90% or more |

Last run: 2026-11-20 (UTC), 10.1 s of test time.
<!-- health:end -->

- Not affiliated with or endorsed by Stripe or Google.
- Test mode only and emulators only. No live keys, no accounts, no card data: card numbers must never reach this code, its logs or its storage.
- The public pages the code relies on are listed in [docs/SOURCES.md](docs/SOURCES.md).
- The webhook handler verifies the signature on the raw body, answers with fixed codes and records each event once; if the work fails nothing is recorded and it answers 500, so Stripe's retry runs again. The kit pins Stripe API version `2026-11-18.endive` (`STRIPE_API_VERSION`) and expects events in it: set it when you create the webhook endpoint (the `api_version` parameter of the create call; the version of an existing endpoint is not changed by an update, so create a new endpoint with the pinned version and disable the old one). An event that carries another `api_version` is processed and logged as `api_version_mismatch`. See the webhook handler page in the knowledge bundle (`okf/concepts/webhook-handler.md`). It is verified with real Stripe test events forwarded by the CLI (see [docs/smoke-results-2026-11-19.md](docs/smoke-results-2026-11-19.md)) and is not yet deployed as a Cloud Function: a wrapper (`createWebhookFunction`) and an event store on Firestore exist and are verified with fakes only.
- Event records expire after `ttlDays` days (default 30): `expiresAt` is stored as a timestamp, but the kit does not create the Firestore time-to-live policy that deletes expired records, so without it they are kept for ever. Create it once per project with `gcloud firestore fields ttls update expiresAt --collection-group=stripeEvents --enable-ttl --database='(default)' --project=<project id>`; deletion is typically within 24 hours of the time. `node scripts/ttl-policy.mjs check --project <project id>` reports whether the policy is active (it is tested with a fake listing and has not been run against a project). See `okf/concepts/data-model.md`.
- Checkout can collect tax IDs: the optional `taxIdCollection` setting (`optional` or `if_supported`) is read from the configuration, never from the request, and is off by default. Verified with a fake Stripe client, not in a sandbox session.
- Checkout options can be set per price in the config (`options`, keyed by price id): `customerCreation` (payment mode only), `automaticTax`, `allowPromotionCodes`, `billingAddressCollection` and `saveAddressToCustomer` (which lets Checkout update the customer's address in Stripe, and is off unless set). Each is off unless set, none can come from the request, and an unknown option or a value that is not allowed is refused when the config is defined. `customerCreation` on a catalogue price sold in subscription mode is refused at sale time with `invalid_price_options`. See `okf/concepts/checkout-session.md`. Verified with a fake Stripe client, not in a sandbox session.
- An optional queued flow (`createQueuedWebhookHandler`, `createEventWorker` and an event ledger) records an event as `queued`, puts it on a queue you provide and answers 200 at once; the worker runs the handler from the queue, a failed run is retried and makes no second record. Off unless wired in. Limits: handler effects are at least once (a crash after the handler and before the record is completed runs it again on the retry), and a job that the queue loses after the endpoint answered 200 is not redelivered by Stripe, so the queue must be durable and the kit has no sweep for records stuck in `queued`. See `okf/concepts/webhook-handler.md`. Verified with fakes and on the Firestore emulator, not with a real queue.
- The checkout function turns a signed-in user and an allowlisted price into a hosted Checkout url: prices and urls come from allowlists in the config, never from the caller, and a live key or a live-mode session is refused. Its automated tests use a fake Stripe client. It was also run once against the Stripe test sandbox on 19 Nov 2026 (`scripts/smoke-checkout.mjs`, by hand): two simultaneous first requests for one user both succeeded, returned a Checkout url on `checkout.stripe.com` and used the same customer. Success and cancel urls are exact-match allowlist entries (no prefixes or patterns), so an app with several return pages lists each of them.
- The portal function (`createPortalSession`) turns a signed-in user into a Stripe billing portal url for that user's own customer, read from the customer store and never created. The return url must be an exact entry of an allowlist in the config, a user with no customer gets the `no_customer` error, and a live-mode session is refused. Configure the customer portal in the Stripe Dashboard first (test mode; the kit does not create the configuration); the session url is short-lived (assume about 5 minutes), so send the user to it at once. Checked with a fake Stripe client; not run against Stripe's test mode or the emulator. The function does no rate limiting: apply it in the caller, for example per user.
- The checkout function's user-to-customer mapping can be kept in Firestore (`createFirestoreCustomerStore`, off unless passed in): a second checkout for the same user reuses the customer, also after a restart, and two first checkouts at the same time end with one customer. The mapping is closed to clients. It is verified on the Firestore emulator, not against a live Stripe account.
- The invoice handlers store an invoice on `invoice.paid`, `invoice.payment_failed`, `invoice.finalized`, `invoice.voided`, `invoice.marked_uncollectible` and `invoice.payment_action_required`, and the next invoice of a subscription on `invoice.upcoming` (a preview from Stripe, under its own document). See `okf/concepts/invoice-events.md`. Verified with fakes and on the Firestore emulator, not with a live Stripe account.
- The subscription sync fetches a subscription from Stripe on subscription events (including paused, resumed and trial-ending) and invoice events and stores its state in Firestore, keeping newer state and cancellations. See `okf/concepts/subscription-sync.md`. It is verified with fakes and with the Firestore emulator, not with real Stripe events or a real Firestore database.
- Two optional parts, off unless you create them and pass them in: a hook that sets one Firebase custom claim from subscription state (keeping the user's other claims, except when another process writes the same user's claims at the same moment, and the 1000 byte limit), and a handler that stores a customer's Stripe entitlements. See `okf/concepts/claims-and-entitlements.md`. Both are verified with fakes, and the entitlement store also on the Firestore emulator, not with a real Firebase project, the Auth emulator or a live Stripe account.
- An optional Auth user-deleted handler (`createCustomerOnUserDeleted`, off unless the app wires it to the trigger) removes the user's customer mapping and nothing else: payment, invoice, subscription and entitlement records stay, the Stripe customer is not touched, and a repeat delivery changes nothing. Deleting many users at once with the Admin SDK (`deleteUsers`) does not fire the trigger, so those users' mappings stay until removed by hand. See `okf/concepts/auth-customer.md`. Verified with fakes and on the Firestore emulator, not in the Firebase emulator.
- An optional Auth user-created handler (`createCustomerOnUserCreated`, off unless the app wires it to the trigger) creates the Stripe customer when a user is created and stores the same mapping the checkout function reads, so a repeat delivery makes no second customer and the first checkout reuses it. The Auth triggers are in Preview (no service level, at-least-once delivery, no event for a first custom-token sign-in, no retry unless enabled), so the checkout function still creates the customer when it is missing. See `okf/concepts/auth-customer.md`. Verified with fakes, not in the Firebase emulator or with a live Stripe account.
- An optional customer record sync (`createCustomerRecordHandlers`) handles `customer.created`, `customer.updated` and `customer.deleted`: it fetches the customer from Stripe again and keeps its user id, tax-exempt setting, a deleted flag and times in `stripeCustomerRecords`, a document a signed-in client may read when it is its own. With the tax ID events (`customer.tax_id.created`, `.updated` and `.deleted`, handled when the Stripe client can list tax IDs) the record also holds the id, type and verification status (`pending`, `verified`, `unverified` or `unavailable`) of each of the customer's tax IDs, at most 100. `customer.created` and `customer.updated` list the tax IDs too and write them with the customer fields, so a record does not depend on which event arrives first; a tax ID event for a customer with no record is skipped as `unknown_customer`, which is harmless. No email, name, address, phone, tax ID value or other metadata is stored. Writes are order-safe, repeat-safe and a deleted customer is not brought back. See `okf/concepts/customer-records.md`. Verified with fakes and on the Firestore emulator, not with a live Stripe account.
- An optional catalogue: handlers for `product.*` and `price.*` events and a one-off sync write the active products and prices to Firestore, and the checkout function can sell a price from that catalogue as well as from its allowlist (the allowlist always wins). Off unless created and passed in. See `okf/concepts/catalogue.md`. Verified with fakes and on the Firestore emulator, not with a live Stripe account.
- `scripts/smoke-checkout.mjs` is a manual smoke run against Stripe's test mode. It is not part of `npm run ci` or any workflow, refuses anything but an `sk_test_` key and the explicit `--run` flag, and prints only fixed lines (no key, id, header or body).

## Security rules

`firestore.rules` ships with the package: a signed-in client may read its own payment, invoice, subscription and customer record documents, and no client may write anything. The kit writes from the server, which bypasses the rules. To deploy, reference the file from `firebase.json` with `"firestore": { "rules": "firestore.rules" }` and run `firebase deploy --only firestore`. A list query must filter on the owner field. The rules use the default collection names. They are checked on the Firestore emulator by `npm run test:emulator`; they have not been deployed to a real project. See `okf/concepts/security-rules.md`.

## Recover missed events

A missed event stays missed unless something fetches it. `createBackfill` lists undelivered events from the last 30 days through the Events API, in pages, and runs each through the same processor the webhook uses, so an event that was recorded before is skipped and a second run changes nothing:

```ts
const process = createEventProcessor({ endpointSecret, store, handlers });
const run = createBackfill({
  events: createStripeEventsApi(testSecretKey), // a test-mode key only
  process,
  types: Object.keys(handlers),
});
const result = await run(); // counts: listed, applied, skipped, duplicates, refused, failed
```

Run it on demand or from a scheduled function. Events older than 30 days cannot be listed. It is verified with a fake Events API and on the Firestore emulator, not against a real Stripe sandbox. See `okf/concepts/backfill.md`.

## Watch upstream changes

`scripts/upstream-watch.mjs` reads ten public sources and opens one GitHub issue, labelled `upstream-change`, for each new change: the release feeds of stripe-node, firebase-functions, firebase-tools and firebase-admin, the Firebase blog feed, the Stripe API changelog and upgrade notes, the Firestore release notes, the Firebase release notes and the Firebase Extensions docs index. Each issue says what changed, links the source, names the part of the kit it may affect and gives the date it was read. See `okf/concepts/upstream-watcher.md`.

- Try it without writing anything: `node scripts/upstream-watch.mjs --dry-run`. It reads the public pages and, through the `gh` command you are signed in with, the existing issues (read only), and prints what it would open.
- A real run (`node scripts/upstream-watch.mjs`) needs `gh` signed in with permission to write issues. It creates the `upstream-change` label if it is missing and opens at most five issues per run.
- It writes nothing to the repository: what it has already reported is remembered in the issues themselves, by a marker comment in each body, open or closed.
- Prereleases of the release feeds and anything dated before 19 November 2026 are not reported. A page without dates gets one issue that records its current headings, and another only when those headings change.
- A source that cannot be read in three runs in a row gets one issue; the count is kept in one issue titled "Upstream watcher status".
- Fetched text is never run. It is stripped of markup, links, mentions and issue references and cut short before it reaches an issue.

## Run the gates

```sh
npm ci && npm run ci
```

`npm run ci` runs, in order: lint, format check, typecheck, the knowledge bundle check and its tests, unit tests with a coverage gate (90 percent on statements, branches, functions and lines overall, and no single file below 60 on any of them; a miss fails the run, and the run also writes a JSON summary and JUnit results into the untracked `coverage` folder), build, package contents check, `npm audit --audit-level=high`, the dependency licence check, the secret scan and the empty-file check (`npm run check:empty-files`, which fails when a tracked file is zero bytes and names it; it has no allowlisted file because none is meant to be empty). Each gate is also a script of its own (see `package.json`).

`npm run test:emulator` runs the store and sync tests against the Firestore emulator (it needs a Java runtime; see `okf/playbooks/run-the-tests.md`). It is not part of `npm run ci` and the GitHub workflow does not run it.

## Licence

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).

## Uninstall and clean up

The kit deploys nothing and has no uninstall hook: removing the package deletes nothing in Firebase or Stripe, and the only delete the kit makes is the removal of a user's customer mapping by the optional user-deleted handler; it never deletes another document, a customer or an endpoint. To clean up a test project, remove:

- the webhook endpoint in the Stripe Dashboard (or `DELETE /v1/webhook_endpoints/{id}`);
- the functions you deployed with it (`firebase functions:delete NAME`, and take them out of the source): the webhook function, the checkout function, the Auth user-created function and any backfill or catalogue sync function;
- the function secrets for the Stripe test key and the endpoint signing secret (`firebase functions:secrets:destroy SECRET_NAME`, after no deployed function uses them);
- the time-to-live policy on `stripeEvents` (`gcloud firestore fields ttls update expiresAt --collection-group=stripeEvents --disable-ttl --database='(default)' --project=<project id>`);
- the collections the kit wrote, if you want the data gone: `stripeEvents`, `stripeCustomers`, `stripeCustomerRecords`, `stripeSubscriptions`, `stripePayments`, `stripeCheckoutSessions`, `stripeInvoices`, `stripeEntitlements`, `stripeProducts` and `stripePrices` (default names). All of it is kept until you delete it;
- the `subscription` custom claim (or your `claimName`) on users, if you used the claims hook.

The customers, subscriptions and payments in Stripe also stay until you delete them there. The order, the details and what each collection holds are in `okf/playbooks/uninstall-and-clean-up.md`.
