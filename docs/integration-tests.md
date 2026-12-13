# Integration tests

`npm run test:integration` runs the kit against the real Stripe test-mode API and the Firestore emulator. The Stripe CLI forwards each event to a local webhook server that uses the kit's handler and the real Firestore stores, so a test follows an event all the way to the stored document. It is separate from `npm test` and `npm run ci`.

## Prerequisites

- A Stripe test-mode secret key (`sk_test_`) or restricted key (`rk_test_`, see [below](#a-restricted-key)) in the environment variable `STRIPE_TEST_SECRET_KEY`. A live key is refused before any request. The key goes only to the test process, never to the emulator, and is never printed.
- The [Stripe CLI](https://docs.stripe.com/stripe-cli) on the path.
- Java 21 for the Firestore emulator (`JAVA_HOME`). The command starts the Firestore, Auth and Cloud Functions emulators together; the Functions emulator runs the small codebase in `test/functions-fixture`. The Firebase CLI is the `firebase-tools` development dependency (`npm ci` installs it), so nothing else is needed for the emulators. The command builds the package first (the fixture loads `dist`).

With any of these missing the command prints one line per missing item and exits 0 without running a test.

## A restricted key

The suite creates, changes and deletes objects in the sandbox, so a restricted key needs more than a deployed function does. The rows below are read from the code of the tests and of the kit, by the rule in the [installation guide](installation-guide.md#restricted-key-permissions). The suite has not been run with a restricted key, the names the Dashboard uses for the resources were not checked, and what the Stripe CLI needs for `stripe listen` and `stripe trigger` is not listed. When a permission is missing, Stripe answers with an error that names it.

| Resource                      | Access |
| ----------------------------- | ------ |
| Customers, with their tax IDs | Write  |
| Products                      | Write  |
| Prices                        | Write  |
| PaymentMethods                | Write  |
| PaymentIntents                | Write  |
| SetupIntents                  | Write  |
| Ephemeral keys                | Write  |
| Subscriptions                 | Write  |
| Subscription Schedules        | Write  |
| Checkout Sessions             | Write  |
| Invoices                      | Write  |
| Refunds                       | Write  |
| Disputes                      | Write  |
| Test clocks                   | Write  |
| Webhook endpoints             | Write  |
| Charges                       | Read   |
| Events                        | Read   |
| Account                       | Read   |

## What the output holds

The command prints its own messages, the build's output (the build gets no key) and the report that the integration reporter writes: the names and results of the tests, the clean-up's lines, and for a failure the error's name, its plain code if it has one, its place and, only for the harness's own errors (a timeout, a failed clean-up step, an untagged object a step left, a failed CLI call), its message. No compared value or other error message is written, because any of them can hold an event or a secret.

Both output streams of the test run are discarded, so nothing a test, a library or a child process writes there is printed or kept, whole or in part. The report is a temporary file whose path only the reporter and the final clean-up have (the test files do not get it); the command prints it through `scripts/redact-output.mjs`, which removes API keys, signing secrets, ephemeral keys, client secrets, webhook signatures and objects marked as events, and then deletes it. When a run ends before the reporter wrote anything, the command says so and shows nothing else.

The emulators never get the key. Their output is discarded too, and the command refuses to run with `KIT_IT_EMULATOR_LOG` set, because an emulator log cannot be filtered. The emulators run in a folder of the run, `.kit-it/<run id>/`, so their debug logs (`firestore-debug.log` and the like) are written there. The folder is removed when the run ends or is asked to stop. A run that is killed outright leaves it; the next run, or the [clean-up command](#interrupted-runs), removes it once no process of that run is left.

These rules cover the command's output and the files it makes. They cannot stop test code that deliberately writes somewhere else; a unit test fails for an integration file that uses a file-writing call. A direct Vitest run with `vitest.integration.config.ts` and a key is refused with a message to use the command; without that file Vitest does not run these tests. To see why a test failed beyond the report, reproduce it in a unit test with made-up values.

## What is covered

| Flow                              | What is asserted in Firestore                                                                                                                                                                                                                                                                                                                                    |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One-off payment                   | the payment document for a paid, a declined and a canceled payment                                                                                                                                                                                                                                                                                               |
| Invoices                          | a paid first invoice; a failed first payment (open invoice, incomplete subscription); a working card then pays the same invoice (paid invoice, active subscription); an open invoice is voided (void invoice)                                                                                                                                                    |
| Refunds and disputes              | a partial refund with its amount, then a full refund (fully refunded); a dispute and its status, then the closed status                                                                                                                                                                                                                                          |
| Refunds on a subscription invoice | a partial then a full refund of a subscription payment is flagged on the invoice document of the user named by the subscription; updating a refund (`charge.refund.updated`) leaves the flags as the charge shows them                                                                                                                                           |
| Subscriptions on test clocks      | active, trialing, renewed period, cancel at period end then canceled, upgrade and downgrade, paused then resumed                                                                                                                                                                                                                                                 |
| Customer and catalogue sync       | a customer record created, its tax exemption changed, a tax id added and removed, a customer deleted; a product and its price created, a product renamed, a price archived, a product deleted                                                                                                                                                                    |
| Duplicate and out-of-order events | the same event delivered twice is answered as a duplicate and changes nothing; an older observation written after a cancellation does not revive the subscription                                                                                                                                                                                                |
| Customer deletion (user erasure)  | with the option on, the user's customer is deleted at Stripe, whether found through the mapping or its customer record; with it off, Stripe is untouched; a customer that only a subscription claims is left alone; a customer Stripe already deleted counts as deleted and a repeat succeeds. Firestore is a fake in this file                                  |
| Backfill                          | payments that no webhook delivered are recovered from the Events API with their stored state, and a second run handles nothing again                                                                                                                                                                                                                             |
| Auth and Functions emulators      | deleting an emulated Auth user runs the user-deleted trigger: the user's customer mapping is removed, another user's mapping and the payment records stay                                                                                                                                                                                                        |
| Checkout sessions                 | an expired session is stored with its mode, user and times and creates no payment; the payment of a completed session is stored (completion is driven through the Stripe CLI, because the hosted Checkout page cannot be driven here)                                                                                                                            |
| Queued function                   | the endpoint answers at once and records only a queued event; the worker, run by the test as a queue would, writes the payment and applies the record; a failing worker leaves the record queued and the retry finishes it with one record; a repeat of a finished event is a duplicate and enqueues nothing                                                     |
| Uninstall                         | a test webhook endpoint is deleted through the API and is gone from the account while a customer stays at Stripe; the subscription claim is taken off users with their other claims kept, and the stored documents stay until a collection is deleted by hand                                                                                                    |
| Functions wiring                  | a created Auth user gets a customer mapping from the user-created trigger (a fake Stripe in the fixture); a signed webhook body posted twice to the webhook function is recorded once, the payment is written once and the second answer is a duplicate; a bad signature and signed JSON that is not an event are answered with fixed codes and recorded nowhere |
| Invoices and claims               | invoice.paid and invoice.payment_failed through the signed webhook, the subscription sync and the claims hook: the stored subscription and the custom claim of an emulated Auth user follow Stripe, other claims stay, a duplicate delivery changes nothing                                                                                                      |

## Clean-up

Every Stripe object a test creates itself is tagged with the metadata key `kit_integration` (a test clock carries the tag as its name). A test step or the clean-up changes, archives or deletes an object only when it carries that key with a tag of the same run; every call in the integration files goes through that check, and a unit test fails for one that does not. An object the kit made through a test's own call, such as a payment sheet's customer, is tagged first only when the test can show that it made it (it was made for the test's own user id, or belongs to a customer already tagged), and is then handled like the others; anything else is left as it is and named in the output. Test clocks (which remove their customers and subscriptions) and customers are deleted at the end of each file, and prices and products are archived there. After the last file, also when tests failed, the command goes through what carries the run's tag: it expires open Checkout Sessions, cancels unfinished PaymentIntents, deletes webhook endpoints, test clocks and customers ([deleting a customer](https://docs.stripe.com/api/customers/delete) cancels its subscriptions), archives prices, and deletes a product without prices or archives one that has them. It lists again, fails the run when one of those is still there, and names the objects that only mention the run, such as sessions the kit made, without touching them. Objects of other runs, however old, are listed or counted and never changed; every run has an id (six hex characters, set by `npm run test:integration` as `KIT_IT_RUN_ID`) that starts its tags, which have the exact shape `kit-it-` and twelve hex characters.

**The kit's own calls.** The erasure, the user-deleted handler, the Checkout function and the payment sheets cancel, expire and delete at Stripe themselves; those calls are not behind the check on each object. They may only be given ids that the test created in this run: a test gives the kit a customer store that holds and answers only a customer carrying the run's tag, or one the kit made for a user id with the run's mark, and an erasure client that lists and deletes only for such a customer and cancels or expires only what such a list gave. A unit test fails for an integration file that gives the kit another store or erasure client.

The kit takes no metadata for a Checkout Session, so a session it makes has no tag. The Checkout tests that would leave one open keep the ids their own create calls got back, check that each was made for the test's user, tag it on that proof and expire it before the customer is removed (deleting a customer does not expire its sessions). The account is never searched for them.

**What stays in the account.** A price cannot be deleted through the API ([manage prices](https://docs.stripe.com/products-prices/manage-prices)), and a product can be [deleted](https://docs.stripe.com/api/products/delete) only when it has no price, so those stay, archived. Finished objects stay too: payments, charges, refunds, disputes, invoices, canceled subscriptions and PaymentIntents, expired sessions, and the events. Objects without the run's tag are never touched. A run that is interrupted before its end skips this; see below.

### Interrupted runs

Each run writes a record, `.kit-it/<run id>.json`, with its id, start time, process ids, the id of the Stripe account its key belongs to and whether its clean-up finished; no key. `npm run test:integration:cleanup`, with the same test-mode key, goes through the records of runs that have no process left and did not finish their clean-up, and does for each what the final clean-up does: it acts only on objects that carry that run's tag, lists them again, and forgets the record when none is left. Objects without the tag are never touched. It needs no emulator or Stripe CLI. `npm run test:integration` only names such runs when it starts; it removes nothing at Stripe for them.

Limits:

- A run with a process still there is left alone, with its process ids; end them first if the run was killed. A stop by `SIGINT`, `SIGTERM` or `SIGHUP` also ends the test processes; a runner killed outright cannot, and its tests can go on.
- Only runs recorded in this checkout are known. Another checkout's or machine's runs are never touched, and deleting `.kit-it` loses the records.
- A run is marked as cleaned, and its record removed, only when the key in use belongs to the account recorded for the run. With a key of another account, a record with no account id (the id could not be read when the run started, or the run stopped before that) or a key whose account cannot be read, the command does nothing for the run, keeps the record and says why. A record that cannot be read at all is also kept and named. Remove such a record by hand once you have checked the account.
- An object that the run did not get to tag, such as one the kit made during a test just before the stop, carries no tag and stays.

To check the clean-up, set `KIT_IT_FORCE_FAILURE` to `after-each` (every test fails after its work) or `during` (every wait for a document fails in the middle of a test) and run the command: the run must fail and still report nothing left.

The objects that `stripe trigger` creates are not tagged by the Stripe CLI itself (it only writes the description "(created by Stripe CLI)"), and other work may use the same test account. `npm run test:integration` therefore adds the run's tag to each object of the fixture it triggers (product, price, Checkout Session, payment method, and the payment intent through the session; the charge takes the intent's), tells the session to make no customer of its own, and refuses to trigger an event whose fixture is not listed. The final clean-up then acts on them as on the others: the price and its product are archived; the payment method, the finished payment, the charge and the session stay; events cannot be tagged. A run that uses `stripe trigger`, at level 1 or on a deployed project, must put the run's tag on each object as it is created (`--add`), and must never change, archive or delete an object that does not carry it: list it instead.

## The record of a test deployment

Every deployment of the kit to a test project writes a record beside it: `node scripts/deploy-manifest.mjs <functions folder> <new manifest file>`, run in the checkout the packed kit was made from. It holds the commit and whether the checkout had local changes, the SHA-256 of the packed kit and of the folder's code and manifest files, and the kit functions the code calls, each with whether the call names `erased`. It reads no secret or environment file and keeps no file content. It says what was in the folder, not what the project runs.

## Golden webhook events

`test/fixtures/stripe-events/` holds one hand-written test-mode event for every event type the kit's handlers register: the subscription events and every invoice event (paid, payment failed, finalized, voided, marked uncollectible, payment action required and upcoming), the checkout, payment and refund events, the dispute events, `checkout.session.expired`, the customer and tax ID events, the product and price events and the entitlement summary event. The ids are made up (`evt_test_...`, `pi_test_0001`, `cs_test_0001`, `ch_test_0001`, `dp_test_0001`, `cus_test_0001`, `txi_test_0001`, `prod_test_0001`, `price_test_0001`) and the events carry no card, email or address data. `npm test` checks the shape of each one and fails when a handler registers an event type that has no fixture.

`npm run test:emulator` replays them through a signed delivery, the real webhook handler and the Firestore emulator, with a fake Stripe that answers each fetch. The replay checks that each event writes the document Stripe describes, a duplicate delivery changes nothing and does not fetch again, a refund or dispute that arrives before its payment is not recorded and is applied once the payment exists, a late older read does not overwrite a newer state, the dispute flags never go back down and the refund flags follow the latest read, and a wrong secret, a tampered body, an old signing time or a missing header is refused with nothing written.
