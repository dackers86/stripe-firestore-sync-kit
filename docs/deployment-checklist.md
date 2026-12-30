# Deployment checklist

What to settle before you run the kit on a real Firebase project, and for each item what shows it, and whether it has been checked on a real project or only on the emulator and with fake clients. The kit works with Stripe test and live keys, and the mode comes from each key. This list is written for a first project in a Stripe sandbox. This page is for the person who installs the kit.

## Modes and projects

The kit reads the mode from each key and uses only events and sessions in that mode, and it has no setting that turns that off. Use a separate Firebase project for test and for live, each with its own Stripe key and webhook signing secret. This is required practice: stored records do not say which mode they came from, so one project must never receive both. The kit does not enforce it. Nothing on this page makes the kit fit for live payments, and no step here moves a project to live mode. For key permissions, rotation, alerting, replay, backups and rate limits see [what a live setup needs](live-setup.md). See [operations.md](operations.md) and [the test-mode-only concept](../okf/concepts/test-mode-only.md).

One Stripe account (or sandbox) per Firebase project. The kit knows a customer by the `firebaseUid` metadata, which is the same kind of value in every app, so two deployments on one Stripe account each receive the other's events and can store the other's subscriptions and run your claims hook for them. The function kit has no setting for this, so give each its own account. If you must share an account with the library functions, give every function that creates customers and the subscription sync the same `customerMetadata` (see the installation guide): the sync then skips a subscription whose customer lacks those entries, with the code `not_own_customer`. Customers made before you set it lack the entries, so add the metadata to them in Stripe first ([update a customer](https://docs.stripe.com/api/customers/update)), or their subscriptions are skipped. The invoice, payment, entitlement, refund and dispute, and session handlers take the same setting: give it to each one you use.

## 1. Keys

- Use one Stripe sandbox secret key, starting `sk_test_`, and store it as a function secret, never in the source, in a committed file or in a log. See step 2 of [the installation guide](installation-guide.md).
- Run `npm run doctor`. Its `api_key` check says whether the variable is set and is a test-mode secret key, and it never prints the value. See [doctor.md](doctor.md).
- A publishable or malformed key makes the kit throw before any request, with a message that does not contain the key.

Checked on a real project: the key and the signing secrets were held as function secrets and were never printed. Not checked: how a live or restricted key behaves on the deployed project. The kit takes either key and uses its mode, so a live key takes real money; this is tested with fake clients only.

## 2. The webhook signing secret

- Each endpoint has its own signing secret, starting `whsec_`. Create the endpoint, then put its secret into a function secret. Do not reuse one secret for two endpoints; the queued and the plain endpoint each have theirs.
- The kit uses the whole `whsec_` string as the key, checks the signature before the age of the request, and refuses a request older than the tolerance (300 seconds by default, at most 3600). See [troubleshooting.md](troubleshooting.md) for each answer (`no_match`, `stale`, `missing_raw_body`).
- When Stripe rolls a secret it signs with both for a while. The signature check accepts a header in which any `v1` entry matches, so a roll needs no downtime; the test is `test/webhook-signature.test.ts`.
- A request has to reach the function with its raw body. Check that your runtime provides it (`missing_raw_body` otherwise).

Checked on a real project: signed test events were accepted by the deployed endpoints. Not checked: a roll of a secret.

## 3. Restricted keys

The kit's Stripe clients accept a restricted key (`rk_`). This page names no scopes, so a restricted key with too few permissions shows up only when a call fails. The Stripe account is a sandbox, so a key can only touch sandbox objects; keep it out of any account that holds anything else.

Not checked: any scope of a restricted key.

## 4. Event record expiry

- Each event record carries `expiresAt`, set `ttlDays` after it was received (30 days by default, from 1 to 365). Without a time-to-live policy the records stay for ever.
- Create the policy once on the field `expiresAt` of the collection group `stripeEvents`. `node scripts/ttl-policy.mjs command --project <project id>` prints the command, and `node scripts/ttl-policy.mjs check --project <project id>` says whether it is active.
- A policy covers one collection group. The ledger of the queued endpoint has another name and needs its own policy, made with `--collection <name>`.
- A new policy took about seven minutes to become active in the deployed run. Deleting an expired record can lag behind `expiresAt`.

Checked on a real project: the policy on `stripeEvents` was created and reported active, and the recorded output of the real check is read by `test/ttl-policy.test.mjs`; policies on two other collections were created, became active and were disabled. Not checked: that an expired record is then deleted.

## 5. Repeated and missed events

- A repeated event is answered `200 duplicate` and runs nothing again, because the event id is already recorded. The golden fixtures replay duplicate, reversed, missing and late events (`test/golden-fixtures.test.ts`).
- A handler can fail after its work and before the record is written, so work can run twice. Keep your own handlers safe to repeat. See `500 processing_failed` in [troubleshooting.md](troubleshooting.md).
- Stripe retries a failed delivery for a limited time. An event that never arrived stays missed unless `createBackfill` fetches it, and it can list events from the last 30 days only. See "Recover missed events" in [operations.md](operations.md).
- A job that the queue loses after the endpoint answered `200` is not redelivered by Stripe. Schedule `createQueuedEventReplay` to put records that stay `queued` back on the queue.

Checked on a real project: a resent event added no second record. With a handler made to fail on purpose, the plain endpoint recorded nothing until the event was resent after the fix, and the queued event stayed `queued` until a queue retry applied it. Not checked: Stripe's own automatic retry of the failed delivery, and the backfill against a real account.

## 6. Monitoring

The kit ships no alerts and no dashboard, and writes no metrics. It logs codes in the function log, and what you watch is up to you. Watch at least:

- `processing_failed` (the handler failed and Stripe will retry), `misconfigured` (a secret is missing or malformed) and `no_match` in a run of failures (a wrong secret or a rolled one);
- `invalid_job` and `processing_failed` in the worker log, and records that stay in `queued`;
- `api_version_mismatch` (a warning that an event carries another API version than the one the kit pins);
- `erasure_incomplete`, if you use the erasure function.

The meaning and the fix of each code are in [troubleshooting.md](troubleshooting.md). Set a billing budget alert on the project; the deployed run used one. Weekly, `npm run health` prints the repository's own health table; it says nothing about your project.

Not checked: any alert policy, because the kit has none.

## 7. Security rules

- Copy the entries of `firestore.rules` into your rules and deploy them: a signed-in client may read its own records and write nothing. The kit writes from the server, which bypasses the rules. Add `firestore.catalogue-display.rules` only if you want the client-readable catalogue, and read its trade-off first ([client-readable-catalogue.md](client-readable-catalogue.md)).
- A list query must filter on the owner field.

Checked: on the Firestore emulator (`test/emulator/security-rules.test.ts`). Checked on a real project: the rules were released. Not checked: the reads and writes of a signed-in and a signed-out client there.

## 8. Rolling back and uninstalling

- The package has no uninstall hook: removing it deletes nothing in Firebase or Stripe. `firebase deploy` is what puts your functions, including the kit's, into Firebase.
- To stop events, delete or disable the webhook endpoint in the Stripe Dashboard. Events sent while it is off are missed. After you turn it on again, run `createBackfill` with `undeliveredOnly: false`, which fetches every event of the last 30 days that you ask for and records each once. The default list of undelivered events did not reliably hold events made while an endpoint was disabled, deleted or not subscribed to the type: see "Recover missed events" in [operations.md](operations.md) for what was checked.
- To take a function back to an earlier version, deploy the earlier source with the Firebase CLI as usual. The records the later version wrote stay in Firestore.
- To remove everything: the endpoint, the functions, the function secrets, the time-to-live policy, the collections and the `subscription` claim, in the order given in `okf/playbooks/uninstall-and-clean-up.md`. The same list is in "Uninstall and clean up" in [operations.md](operations.md).
- On a shared Stripe account, delete or archive only objects you tagged yourself. An untagged object cannot be told from someone else's. See [integration-tests.md](integration-tests.md).

Checked on a real project: the endpoints, the functions, the secrets, two time-to-live policies, the collections and the claim of a test deployment were removed; the task queue stays after `firebase functions:delete` and is deleted by hand. Not checked: the rules step, deleting the project, and what happens to a deleted function's event trigger.

## What is verified, and what is not

Verified, in every pull request: unit tests with fake clients, the Firestore emulator tests, golden event fixtures and the checks of `npm run ci`.

Verified locally against the Stripe test API: `npm run test:integration` with a test key (see [integration-tests.md](integration-tests.md)); it is not run in continuous integration.

Verified on a real test project, in one run: a packed install, real function secrets, signed test deliveries to the plain and the queued endpoint, a resent event, the Auth user-created and user-deleted functions, the time-to-live policy on `stripeEvents`, and the uninstall notes up to teardown.

Not verified on a real project: checkout, claims, the mobile payment sheets, the backfill and catalogue sync functions, the erasure function, a delivery retried after a failure, a rolled signing secret, the rules as a client meets them, a second run, and anything with a real card. The kit takes live keys too and uses their mode, so a live key takes real money. Keep the test and live projects separate; this list is written for a test-mode project.
