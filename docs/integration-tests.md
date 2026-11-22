# Integration tests

`npm run test:integration` runs the kit against the real Stripe test-mode API and the Firestore emulator. The Stripe CLI forwards each event to a local webhook server that uses the kit's handler and the real Firestore stores, so a test follows an event all the way to the stored document. It is separate from `npm test` and `npm run ci`.

## Prerequisites

- A Stripe test-mode secret key in the environment variable `STRIPE_TEST_SECRET_KEY`. A live or restricted key is refused before any request. The key goes only to the test process, never to the emulator, and is never printed.
- The [Stripe CLI](https://docs.stripe.com/stripe-cli) on the path.
- Java 21 for the Firestore emulator (`JAVA_HOME`).

With any of these missing the command prints one line per missing item and exits 0 without running a test.

## What is covered

| Flow                         | What is asserted in Firestore                                                                                    |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| One-off payment              | the payment document for a paid and a declined payment                                                           |
| Subscriptions on test clocks | active, trialing, renewed period, cancel at period end then canceled, upgrade and downgrade, paused then resumed |

## Clean-up

Every Stripe object a test creates is tagged. Test clocks (which remove their customers and subscriptions) and customers are deleted at the end of each file; prices and products are archived, because Stripe does not delete them. A final check sweeps tagged customers and test clocks older than an hour and then asserts that none remain.
