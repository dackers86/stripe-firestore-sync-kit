# Test guide

How to check each feature of the kit with this app. Set it up and start the emulators as the [readme](README.md) says. The behaviour each check expects is described in the [features page](../docs/features.md) and the [installation guide](../docs/installation-guide.md); open them in the clone.

## Before you start

- Note the commit of the clone, the SHA-256 of the packed tarball (`shasum -a 256`), and the versions of Node.js, npm, Java and the Firebase CLI.
- Use the emulators and Stripe test mode only. Features marked "key" in the table need a restricted test-mode key. Never use a live key, and never print or commit a key.
- Tag every Stripe object you make, for example with a metadata key of your own and the date, and remove only objects that carry your tag.
- To receive Stripe's own test events on the local functions, forward them with the [Stripe CLI](https://docs.stripe.com/stripe-cli) and use the signing secret it gives as `STRIPE_WEBHOOK_SECRET`.
- Call a signed-in function as a user of the Auth emulator, and read the documents in the Firestore emulator.

## Sample data and the task functions

1. The Checkout and sheet functions sell only the prices listed in the document `sampleConfig/prices`. With the Firestore emulator running, create it with one field per price (the price id as the field name, `"payment"` or `"subscription"` as the value):

```sh
curl -s -X POST "http://localhost:8080/v1/projects/PROJECT_ID/databases/(default)/documents/sampleConfig?documentId=prices" \
  -H 'Content-Type: application/json' \
  -H 'Authorization: Bearer owner' \
  -d '{"fields":{"price_REPLACE_ME":{"stringValue":"subscription"}}}'
```

Replace `PROJECT_ID` with the project id of the emulator (the one in `firebase emulators:start --project`). The `Authorization: Bearer owner` header is for the emulator only: it lets the command write past the rules of the app. Never use it against a deployed project.

2. `backfill` and `catalogueSync` are task functions, so only trusted code may start them. From trusted server code, enqueue each one with the Admin SDK: `getFunctions().taskQueue("backfill").enqueue({})` and `getFunctions().taskQueue("catalogueSync").enqueue({})` (the functions are in `functions/src/maintenance.ts`).

## Checks by feature

For each feature record **pass**, **fail** or **not tested**, with what you saw. A feature with no run is not tested.

| Feature                       | Key | Do                                                                                                                                                                                          | It passes when                                                                                                                                                        |
| ----------------------------- | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Webhook handler               | no  | Send a signed event with `npm run send`, then send the same id again. Send new ids with `npm run send -- stripeWebhook evt_bad_1 wrong-secret`, and the same with `changed-body` and `old`. | The first is recorded once in `stripeEvents`, the repeat is answered as a duplicate, and each refused delivery writes nothing.                                        |
| Mode of the key               | no  | `npm run send -- stripeWebhook evt_bad_2 livemode`, while the key is a test key.                                                                                                            | It is refused and nothing is written.                                                                                                                                 |
| Queued endpoint and worker    | no  | `npm run send -- queuedWebhook evt_local_2`, twice.                                                                                                                                         | The endpoint answers 200 as queued, the worker finishes the record, and the repeat runs nothing again.                                                                |
| Event types without a handler | no  | The event that `npm run send` sends has no handler.                                                                                                                                         | It is recorded as skipped and answered 200, and no other document is written.                                                                                         |
| Checkout                      | yes | Call `checkout` for a one-off and for a subscription price listed in `sampleConfig/prices`, also with a price and a return address that are not listed, and signed out.                     | A session address is returned for listed values only. The same user and subscription price get the same open session again.                                           |
| Billing portal                | yes | Call `portal` signed in with a customer, signed in without one, and signed out.                                                                                                             | Only the signed-in user with a customer gets an address, for their own customer.                                                                                      |
| Mobile payment sheet          | yes | Call `paymentSheet` for a one-off price and `subscriptionSheet` for a recurring price, each twice, and signed out.                                                                          | Each returns the client secret, the ephemeral key secret and the customer id, to a signed-in user only, and a repeat does not leave two payable things for one price. |
| Customers                     | yes | Create a user in the Auth emulator. Change and then delete the customer in Stripe.                                                                                                          | One customer is created and mapped to the user. The customer record follows the change and is marked deleted, and does not come back.                                 |
| Payments and invoices         | yes | Complete a payment and a subscription with Stripe test cards, and let one fail.                                                                                                             | The payment, session and invoice documents hold what Stripe reports.                                                                                                  |
| Subscriptions and claims      | yes | Subscribe, then cancel.                                                                                                                                                                     | The subscription document follows Stripe, and the user's custom claim is added and then removed.                                                                      |
| Refunds and disputes          | yes | Refund a payment, and use a test card that is disputed.                                                                                                                                     | The refund and dispute fields are written on the payment or invoice document.                                                                                         |
| Entitlements                  | yes | Give a product a feature, subscribe, cancel, then delete the customer.                                                                                                                      | The user's entitlement document gains and loses the feature, and stays empty after the deletion.                                                                      |
| Catalogue and its sync        | yes | Create and change a product and price, then run `catalogueSync`.                                                                                                                            | The catalogue and display documents hold the active products and prices.                                                                                              |
| Backfill                      | yes | Create events while the app receives none, then run `backfill`, twice.                                                                                                                      | The missed events are handled once.                                                                                                                                   |
| Erasing a user's data         | yes | Give a user a subscription and an open session, then delete the user in the Auth emulator. Wait two minutes.                                                                                | The subscription is canceled, the session expired, and no record of the user is left or written again.                                                                |
| Firestore rules               | no  | Read and write documents as a signed-in client, another user and a signed-out client.                                                                                                       | A user reads only their own records, client writes are refused, and the event, customer mapping, trial and erased-user collections are closed.                        |
| Function kit                  | yes | Follow `function-kit/README.md` in the clone with the emulators.                                                                                                                            | Every exported function loads and behaves as that page says.                                                                                                          |

`backfill` and `catalogueSync` are task functions: start them from trusted code, here with `npm run task -- backfill`, never from a client. List the prices that `checkout` and the sheets may sell first, with `npm run price -- <price id> payment` or `subscription`.

## Report

For each feature: the result, the steps that show it, and the first error word for word when it fails. Add the commit, the tarball SHA-256 and the versions, and list the Stripe objects you made and removed. Leave keys, secrets and personal data out.
