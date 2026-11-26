# A deployed run on a real test project

On 23 November 2026 the kit was installed from its packed tarball (`npm pack`, not the registry) on a dedicated Firebase test project in `europe-west2` (Blaze plan, Firestore in native mode, Auth with email and password, a 5 GBP budget alert) against a Stripe test account, to check what the emulators and fakes cannot: a real deploy, real secrets, the real time-to-live policy, real Stripe deliveries. This page records what was done and seen. The project id, function addresses and endpoint ids are left out on purpose. Test mode only; no live key or object was involved.

## What was deployed

A throwaway functions folder outside the repository, wired as `docs/installation-guide.md` shows:

| Function                         | Kind                            | Purpose                                                                                                                                                                                           |
| -------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stripeWebhook`                  | second generation, HTTPS        | `createWebhookFunction` with the subscription, invoice, payment, session, flag, customer record, catalogue and entitlement handlers joined by `composeHandlers`; records events in `stripeEvents` |
| `stripeWebhookQueued`            | second generation, HTTPS        | `createQueuedWebhookHandler`; ledger in a second collection, `stripeQueuedEvents`                                                                                                                 |
| `stripeWorker`                   | second generation, task queue   | `createEventWorker` with the same handlers                                                                                                                                                        |
| `onUserCreated`, `onUserDeleted` | first generation, Auth triggers | `createCustomerOnUserCreated`, `createCustomerOnUserDeleted`                                                                                                                                      |

The Stripe test key and each endpoint's signing secret are function secrets (`STRIPE_TEST_KEY` at the time of this run, since renamed `STRIPE_KEY` in the samples; `STRIPE_WEBHOOK_SECRET`, `STRIPE_WEBHOOK_SECRET_QUEUED`). Two Stripe test endpoints were registered through the API with the pinned API version and all 37 handled event types; each signing secret went from the API answer straight into Secret Manager and was never printed. The kit's `firestore.rules` were released and the time-to-live policy on `stripeEvents.expiresAt` was created with the command that `node scripts/ttl-policy.mjs command` prints.

## What was seen

- A signed `payment_intent.succeeded` from `stripe trigger`, sent to both endpoints, was accepted by both: the event record has the outcome `applied` in `stripeEvents` and in `stripeQueuedEvents`, and the payment document exists. After a fuller run both collections held the same number of records (56), with the same outcomes per type.
- Events from `stripe trigger` fixtures that carry no Firebase user id are recorded as skipped with their reason (`no_user_id`, `no_uid`, `no_subscription`) and write nothing else, as designed. Events for objects created with the user id in their metadata were applied: a customer record (created, tax-exempt change, deleted), a product and price (created, product renamed), a subscription (created with its first invoice paid, then set to cancel at period end, then canceled), the paid invoice, a one-off payment, and a partial refund (the payment document shows `refunded`, `amountRefunded` 500 and `fullyRefunded` false).
- A resent event (`stripe events resend`) added no second record.
- Creating an Auth user ran `onUserCreated` in about three seconds: Stripe got one customer and the mapping appeared (its document id is a hash of the user id). Deleting the user ran `onUserDeleted`: the mapping was removed and the Stripe customer stayed, as the notes say.
- The time-to-live check reported `active` for `stripeEvents` (`test/fixtures/gcloud-ttl/` holds the real `gcloud firestore fields ttls list` output for a policy being created, active, and after it was disabled; `test/ttl-policy.test.mjs` reads them). Creating a policy took about seven minutes to become active. A policy covers one collection group: the one on `stripeEvents` does not cover a ledger collection with another name, which needs its own.

## What the setup needed, and what went wrong

- The deploying account needs these APIs enabled on the project: Cloud Functions, Cloud Build, Artifact Registry, Cloud Run, Secret Manager, Cloud Tasks, Eventarc (the Firebase CLI asks for it for any second-generation function, also an HTTPS one), Cloud Billing (the CLI checks the project's billing), Firebase Rules, Firestore, Identity Toolkit, Cloud Resource Manager and Service Usage. Pub/Sub only gets a service identity. The Firebase Extensions API is optional (without it the CLI cannot list extensions and goes on). A deploy account without the right to enable APIs stops at the first missing one.
- A `file:` dependency on the packed kit must point inside the functions folder (`file:./kit.tgz`); a path outside it is not uploaded and the cloud build fails.
- The deploy ended each time with "could not set up cleanup policy" for the container images. The deploying account in this run (project-scoped, without an Artifact Registry administration role) cannot set that policy, so old function images accumulate (a small monthly cost) until they are deleted. A role that can administer Artifact Registry repositories, or setting the policy as an owner once, would fix it.
- The objects made by `stripe trigger` fixtures carry no tag, and the test account is shared, so they could not be told apart from other users' objects afterwards. In this run they were not tagged and some were removed on the strength of their creation time and the CLI description alone; that was not proof of ownership and is not to be repeated (see the rule in `docs/integration-tests.md`).
- The first-generation Auth triggers worked without Eventarc or Pub/Sub. The second-generation form named in the installation guide (`firebase-functions/identity`) was not tried.

## Not covered by this run

Claims, checkout, the mobile payment sheets, the backfill and catalogue sync functions, the erasure function, the Auth user-created trigger under load, a dispute for a payment with a user id, and every flow with a real card that needs authentication. Redelivery after a failing handler was not forced on the deployed function. The numbers above are from one run.

## Keeping the test environment

The project and the two Stripe test endpoints are not taken down: they stay as a test environment for further deployed runs. What keeps that safe:

1. The budget alert on the project stays (5 GBP a month, scoped to the project). It only notifies. When it fires, investigate the cost and pause further runs until the cause is known.
2. The rule, set on 23 November 2026, is that the key of the deploying account is rotated every 30 days (the first rotation is due on 22 December 2026; none has happened yet) and deleted, with the account, if the environment is retired. It is used only through `GOOGLE_APPLICATION_CREDENTIALS` in the environment of a single command, never stored in a repository, a fixture or a shell profile, and the broad Firebase login is not used.
3. Container images pile up in Artifact Registry because the deploying account cannot set a cleanup policy. Check their number and size once a month (an estimate, not a measured figure: at this size it should be small) and delete old ones, or ask an owner to set the policy once.
4. Objects on the shared Stripe test account follow the rule in [integration-tests.md](integration-tests.md): tag your own, never delete or archive an untagged one.
5. Stop conditions: a live-mode key or object stops the work at once. Test mode only.
6. A retirement checklist stays ready: the functions (including the queue), the secrets, the time-to-live policies, the rules, the data collections, the Stripe endpoints, the buckets and images, the Auth users, then the key and the account.

No continuous integration job is connected to the project.

## Uninstall

The steps of `okf/playbooks/uninstall-and-clean-up.md` were checked against what the deploy created, without tearing the project down. The notes were incomplete: see the section "What a deployed run showed" there.
