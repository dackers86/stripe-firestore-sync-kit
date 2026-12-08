# Test app for stripe-firestore-sync-kit

A small Firebase app that wires the features of the kit, organised by feature, and runs on the local emulators. The [test guide](TESTING.md) says what to check for each feature. It is not affiliated with, endorsed by or maintained by Stripe or Google.

## Needs

Node.js 22, npm 10, Java 21 or later (Firestore emulator), and a copy of the repository to build the package. Features that call Stripe also need a restricted test-mode key. Never use a live key.

## Set up

Copy this folder out of the clone, so that it is used as an app of its own. Below, `KIT` is the clone and `APP` the copy.

```sh
(cd KIT && npm ci && npm run build && npm pack)
cp KIT/dacks_developer-stripe-firestore-sync-kit-0.0.1.tgz APP/functions/
cd APP
npm install --no-audit --no-fund
(cd functions && npm install --no-audit --no-fund)
cp functions/node_modules/@dacks_developer/stripe-firestore-sync-kit/firestore.rules firestore.rules
```

Make the local secrets file with made-up values. It is ignored by git.

```sh
printf 'STRIPE_KEY=sk_test_%s\nSTRIPE_WEBHOOK_SECRET=whsec_%s\nERASED_MARK_KEY=%s\n' "$(openssl rand -hex 12)" "$(openssl rand -hex 16)" "$(openssl rand -hex 16)" > functions/.secret.local
```

For the features that call Stripe, replace the made-up `STRIPE_KEY` in that file with a restricted test-mode key and restart the emulators. Remove the key when the test ends.

## Run

```sh
npm run emulators
```

In a second terminal:

```sh
npm run send
npm run send -- queuedWebhook evt_local_2
```

The `emulators` script sets `GCE_METADATA_HOST` to a local address where nothing listens, so that the emulated functions do not look for a cloud metadata server. Do not set it for a deployed app.

## Features

| Feature                                    | Function                            | Source                         | Needs a Stripe test key |
| ------------------------------------------ | ----------------------------------- | ------------------------------ | ----------------------- |
| Webhook handler, unhandled event types     | `stripeWebhook`                     | `functions/src/webhook.ts`     | no                      |
| Queued endpoint and worker                 | `queuedWebhook`, `eventWorker`      | `functions/src/queued.ts`      | no for unhandled types  |
| Checkout, one-off and subscription         | `checkout`                          | `functions/src/signed-in.ts`   | yes                     |
| Billing portal                             | `portal`                            | `functions/src/signed-in.ts`   | yes                     |
| Mobile payment and subscription sheets     | `paymentSheet`, `subscriptionSheet` | `functions/src/signed-in.ts`   | yes                     |
| Customer on sign-up                        | `userCreated`                       | `functions/src/users.ts`       | yes                     |
| Erasing a user's data                      | `userDeleted`                       | `functions/src/users.ts`       | yes                     |
| Payments, invoices, subscriptions, claims  | handlers                            | `functions/src/handlers.ts`    | yes                     |
| Refunds, disputes, entitlements, customers | handlers                            | `functions/src/handlers.ts`    | yes                     |
| Catalogue sync and backfill                | `catalogueSync`, `backfill`         | `functions/src/maintenance.ts` | yes                     |
| Firestore rules                            | the shipped `firestore.rules`       | copied during set-up           | no                      |

Prices that Checkout and the sheets may sell are read from the Firestore document `sampleConfig/prices`, as `{ "<price id>": "payment" }` or `"subscription"`. Until the document lists a price, the signed-in functions answer `INTERNAL`. List one before you call them, with the emulators running:

```sh
npm run price -- price_REPLACE_ME subscription
```

The billing portal also needs a portal configuration in the Stripe account.

`catalogueSync` and `backfill` are task functions. Start one from trusted code, here with:

```sh
npm run task -- backfill
```

The ready-made function kit is the main entry of the same package, with its own install steps in `docs/function-kit.md` of the repository.

## Stripe test mode

Objects made while testing stay in the Stripe account. Tag them, and remove only the ones that carry the tag.
