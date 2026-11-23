# Operations

Security rules, recovering missed events, watching upstream changes and removing the kit.

## Security rules

The kit is for Stripe test mode and the Firebase emulators only: it uses no live keys and no live accounts, and card numbers must never reach this code, its logs or its storage. A live key, a restricted key, a live-mode event and a live-mode session are refused.

`firestore.rules` ships with the package: a signed-in client may read its own payment, invoice, subscription and customer record documents, and no client may write anything. The kit writes from the server, which bypasses the rules. To deploy, reference the file from `firebase.json` with `"firestore": { "rules": "firestore.rules" }` and run `firebase deploy --only firestore`. A list query must filter on the owner field. The rules use the default collection names. They are checked on the Firestore emulator by `npm run test:emulator` and are not tested against a deployed project. See `okf/concepts/security-rules.md`.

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

Run it on demand or from a scheduled function. Events older than 30 days cannot be listed. It is tested with a fake Events API and on the Firestore emulator, not against a real Stripe sandbox. See `okf/concepts/backfill.md`.

## Watch upstream changes

`scripts/upstream-watch.mjs` reads ten public sources and opens one GitHub issue, labelled `upstream-change`, for each new change: the release feeds of stripe-node, firebase-functions, firebase-tools and firebase-admin, the Firebase blog feed, the Stripe API changelog and upgrade notes, the Firestore release notes, the Firebase release notes and the Firebase Extensions docs index. Each issue says what changed, links the source, names the part of the kit it may affect and gives the date it was read. See `okf/concepts/upstream-watcher.md`.

- Try it without writing anything: `node scripts/upstream-watch.mjs --dry-run`. It reads the public pages and, through the `gh` command you are signed in with, the existing issues (read only), and prints what it would open.
- A real run (`node scripts/upstream-watch.mjs`) needs `gh` signed in with permission to write issues. It creates the `upstream-change` label if it is missing and opens at most five issues per run.
- **The weekly workflow.** `.github/workflows/upstream-watch.yml` runs the script every Monday at 06:43 UTC and can be started by hand (Actions, upstream-watch, Run workflow). Its job token has only `contents: read` and `issues: write`, it uses no secret, and it opens at most five issues per run. A scheduled run only prints what it would open, like `--dry-run`, unless the repository variable `UPSTREAM_WATCH_LIVE` is set to `true`; a run started by hand has the input `dry_run`, on by default, and opens issues only when it is switched off. Turning it live is the owner's decision, made after reading a dry run.
- It writes nothing to the repository: what it has already reported is remembered in the issues themselves, by a marker comment in each body, open or closed.
- Prereleases of the release feeds and anything dated before 19 November 2026 are not reported. A page without dates gets one issue that records its current headings, and another only when those headings change. Every read asks for English; a page whose headings come back in another script than the recorded ones is logged as not compared and opens nothing.
- A source that cannot be read in three runs in a row gets one issue; the count is kept in one issue titled "Upstream watcher status".
- To see which part of the kit a change may touch, add `--drafts <folder>`: a draft impact note (areas, files, tests, a suggested test and a severity) is saved there for each change the run chose. `node scripts/upstream-impact.mjs --items <file.json> --out <folder>` does the same for a saved list. The drafts are local files; nothing is filed and no code is changed.
- Fetched text is never run. It is stripped of markup, links, mentions and issue references and cut short before it reaches an issue.

## Uninstall and clean up

The kit deploys nothing and has no uninstall hook: removing the package deletes nothing in Firebase or Stripe, and the only deletes the kit makes are the removal of a user's customer mapping by the optional user-deleted handler, the removal of an unlinked-subscription record once its subscription is attached to a user or Stripe no longer has it, and the optional erasure function (`createUserErasure`, off unless you wire it), which removes the records of a user you name from the collections listed in [user-erasure.md](user-erasure.md) and, only when `deleteStripeCustomer` is set, that user's Stripe customer; it never deletes another document, a customer or an endpoint. To clean up a test project, remove:

- the webhook endpoint in the Stripe Dashboard (or `DELETE /v1/webhook_endpoints/{id}`);
- the functions you deployed with it (`firebase functions:delete NAME`, and take them out of the source): the webhook function, the checkout function, the Auth user-created function and any backfill or catalogue sync function;
- the function secrets for the Stripe test key and the endpoint signing secret (`firebase functions:secrets:destroy SECRET_NAME`, after no deployed function uses them);
- the time-to-live policy on `stripeEvents` (`gcloud firestore fields ttls update expiresAt --collection-group=stripeEvents --disable-ttl --database='(default)' --project=<project id>`);
- the collections the kit wrote, if you want the data gone: `stripeEvents`, `stripeCustomers`, `stripeTrials`, `stripeCustomerRecords`, `stripeSubscriptions`, `stripeUnlinkedSubscriptions`, `stripePayments`, `stripeCheckoutSessions`, `stripeInvoices`, `stripeEntitlements`, `stripeProducts` and `stripePrices` (default names). All of it is kept until you delete it;
- the `subscription` custom claim (or your `claimName`) on users, if you used the claims hook.

If you used the queued flow, also remove its Cloud Tasks queue (named like the worker function) and, for a ledger collection with a name other than `stripeEvents`, its own time-to-live policy. After deleting functions, check for left-over Cloud Run services, container images in Artifact Registry and the function source buckets (what a deployed run found is in `okf/playbooks/uninstall-and-clean-up.md`).

The customers, subscriptions and payments in Stripe also stay until you delete them there. The order, the details and what each collection holds are in `okf/playbooks/uninstall-and-clean-up.md`.
