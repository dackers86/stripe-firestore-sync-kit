# Integration tests

`npm run test:integration` runs the kit against the real Stripe test-mode API and the Firestore emulator. The Stripe CLI forwards each event to a local webhook server that uses the kit's handler and the real Firestore stores, so a test follows an event all the way to the stored document. It is separate from `npm test` and `npm run ci`.

## Prerequisites

- A Stripe test-mode secret key in the environment variable `STRIPE_TEST_SECRET_KEY`. A live or restricted key is refused before any request. The key goes only to the test process, never to the emulator, and is never printed.
- The [Stripe CLI](https://docs.stripe.com/stripe-cli) on the path.
- Java 21 for the Firestore emulator (`JAVA_HOME`). The command starts the Firestore, Auth and Cloud Functions emulators together; the Functions emulator runs the small codebase in `test/functions-fixture`, which needs the built package (`npm run build`).

With any of these missing the command prints one line per missing item and exits 0 without running a test.

## What is covered

| Flow                              | What is asserted in Firestore                                                                                                                                                                                                                                                                                                   |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One-off payment                   | the payment document for a paid and a declined payment                                                                                                                                                                                                                                                                          |
| Invoices                          | a paid first invoice; a failed first payment (open invoice, incomplete subscription); a working card then pays the same invoice (paid invoice, active subscription)                                                                                                                                                             |
| Refunds and disputes              | a partial refund with its amount, then a full refund (fully refunded); a dispute and its status, then the closed status                                                                                                                                                                                                         |
| Subscriptions on test clocks      | active, trialing, renewed period, cancel at period end then canceled, upgrade and downgrade, paused then resumed                                                                                                                                                                                                                |
| Customer and catalogue sync       | a customer record created, its tax exemption changed, a tax id added and removed, a customer deleted; a product and its price created, a product renamed, a price archived, a product deleted                                                                                                                                   |
| Duplicate and out-of-order events | the same event delivered twice is answered as a duplicate and changes nothing; an older observation written after a cancellation does not revive the subscription                                                                                                                                                               |
| Customer deletion (user erasure)  | with the option on, the user's customer is deleted at Stripe, whether found through the mapping or its customer record; with it off, Stripe is untouched; a customer that only a subscription claims is left alone; a customer Stripe already deleted counts as deleted and a repeat succeeds. Firestore is a fake in this file |
| Backfill                          | payments that no webhook delivered are recovered from the Events API with their stored state, and a second run handles nothing again                                                                                                                                                                                            |
| Auth and Functions emulators      | deleting an emulated Auth user runs the user-deleted trigger: the user's customer mapping is removed, another user's mapping and the payment records stay                                                                                                                                                                       |

## Clean-up

Every Stripe object a test creates is tagged. Test clocks (which remove their customers and subscriptions) and customers are deleted at the end of each file; prices and products are archived, because Stripe does not delete them. Every run has an id (six hex characters, set by `npm run test:integration` as `KIT_IT_RUN_ID`) that starts the tag of everything the run creates, so the tag keeps its exact shape `kit-it-` and twelve hex characters. A final check sweeps tagged customers and test clocks older than an hour, the same rule as before, and then asserts that none carrying this run's id remain. Tagged objects of other runs (an interrupted run, or another run on the same account) do not fail the check: it prints a warning with their number, and the hour sweep removes them once they are old enough.

## Golden webhook events

`test/fixtures/stripe-events/` holds one hand-written test-mode event for every event type the kit's handlers register: the subscription and invoice events, the checkout, payment and refund events, the dispute events and `checkout.session.expired`. The ids are made up (`evt_test_...`, `pi_test_0001`, `cs_test_0001`, `ch_test_0001`, `dp_test_0001`) and the events carry no card, email or address data. `npm test` checks the shape of each one and fails when a handler registers an event type that has no fixture.

`npm run test:emulator` replays them through a signed delivery, the real webhook handler and the Firestore emulator, with a fake Stripe that answers each fetch. The replay checks that each event writes the document Stripe describes, a duplicate delivery changes nothing and does not fetch again, a refund or dispute that arrives before its payment is not recorded and is applied once the payment exists, a late older read does not overwrite a newer state, flags never go back down, and a wrong secret, a tampered body, an old signing time or a missing header is refused with nothing written.
