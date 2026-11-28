# stripe-firestore-sync-kit

> [!IMPORTANT]
> ⚠️ **This is an independent community project.** It is not affiliated with, endorsed by or maintained by Stripe or Google. Stripe, Firebase and Firestore are trademarks of their respective owners.

A Firebase function kit: an npm package that exports Cloud Functions factories which keep Stripe and Firestore in sync, for test and live Stripe keys, with the mode read from each key. It holds the webhook handler, the checkout session and billing portal functions, the stores and handlers that write payments, invoices, subscriptions, customers and entitlements to Firestore, a key guard that reads the mode of each key, and the build and quality checks.

**Status:** alpha, private, not published.

The first release is version 0.0.1. It is not proven in production: the known limits are in [the features page](docs/features.md). Contributions are welcome; see `CONTRIBUTING.md` (in the repository, not in the package) in the repository.

The kit works with Stripe test and live keys. Each client reads the mode from its key, and an event or object is used only in that mode. Use a separate Firebase project for test and for live, each with its own Stripe key and webhook signing secret. This is required practice: stored records do not say which mode they came from, so one project must never receive both. The kit does not enforce it.

Not affiliated with or endorsed by Stripe or Google.

## What it supports

| Supported                                                                             | Not supported                                      |
| ------------------------------------------------------------------------------------- | -------------------------------------------------- |
| Stripe test and live keys, secret and restricted, with the mode read from each key    | Events and objects in a mode other than the key's  |
| Firestore as the store, with a memory store for tests                                 | Other databases                                    |
| Cloud Functions for Firebase (`firebase-functions` 7.4 or later), Node.js 22 or later | Other hosting platforms                            |
| Stripe API version `2026-11-18.endive` (`STRIPE_API_VERSION`)                         | Events in another API version (logged, not fixed)  |
| Webhooks, hosted Checkout, billing portal, subscriptions, invoices, entitlements      | Card data of any kind: it must never reach the kit |

**Refunds and disputes do not change access.** The kit writes the refund and dispute fields on the payment or invoice record (`refunded`, `amountRefunded`, `fullyRefunded`, `disputed` and the dispute status). It changes no access: payment status, subscription records and entitlements follow only what Stripe reports. Your app must remove access itself, using these fields, when a refund or dispute should end a purchase. Stripe's [refunds](https://docs.stripe.com/refunds) reference describes the refund and dispute events; it does not say how an app should treat access.

## Install

The package is private and is not on a registry. Build it, put the tarball inside your Firebase `functions/` folder, and install it there:

```sh
npm ci && npm run build && npm pack
cp stripe-firestore-sync-kit-0.0.1.tgz functions/
(cd functions && npm install --no-audit --no-fund ./stripe-firestore-sync-kit-0.0.1.tgz)
```

The ready-made function kit (`function-kit/` in the repository) is a separate package with its own install steps, in its README. `stripe` 23.2.0 or later below 24 is a required peer dependency. `firebase-admin` and `firebase-functions` are optional peers. The full setup is in the [installation guide](docs/installation-guide.md).

## Usage

```ts
import { onRequest } from 'firebase-functions/v2/https';
import { defineSecret } from 'firebase-functions/params';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import {
  createFirestoreErasedStore,
  createFirestoreEventStore,
  createFirestoreInvoiceStore,
  createInvoiceHandlers,
  createInvoiceStripeClient,
  createWebhookFunction,
} from 'stripe-firestore-sync-kit';

const stripeKey = defineSecret('STRIPE_KEY');
const webhookSecret = defineSecret('STRIPE_WEBHOOK_SECRET');
const erasedKey = defineSecret('ERASED_MARK_KEY'); // 16 or more characters; the erasure uses the same one

initializeApp();

export const stripeWebhook = onRequest(
  { secrets: [stripeKey, webhookSecret, erasedKey] },
  (req, res) => {
    const db = getFirestore();
    return createWebhookFunction({
      endpointSecret: () => webhookSecret.value(),
      store: createFirestoreEventStore(db),
      handlers: createInvoiceHandlers({
        erased: createFirestoreErasedStore(db, { key: erasedKey.value() }),
        stripe: createInvoiceStripeClient(stripeKey.value()),
        invoices: createFirestoreInvoiceStore(db),
      }),
    })(req, res);
  },
);
```

The webhook verifies the signature on the raw body, records each event once and answers with fixed codes.

## Limits of event handling

- **An old preview can remain.** When Stripe has no next invoice for a subscription, for example one that is set to end or has ended, `invoice.upcoming` is recorded as skipped (`no_upcoming_invoice`) and a preview stored earlier under `upcoming_<subscription id>` is not removed. Read it together with the status of the subscription.
- **Queued flow: nothing replays a record that stays `queued`.** When a job has used up the retries of your queue, its record stays `queued` and the kit does not sweep it. Give the queue a retry setting with backoff (see the [installation guide](docs/installation-guide.md)), watch for such records, and resend the event to the queued endpoint (see `docs/live-setup.md` (in the repository, not in the package)).

## Configuration

Every parameter, its default and the Stripe and Firebase steps are in the [installation guide](docs/installation-guide.md). What each part does, and its limits, is in [features](docs/features.md). Security rules, recovering missed events, the upstream watcher and uninstalling are in [operations](docs/operations.md). The public pages the code relies on are listed in [sources](docs/SOURCES.md). The flows are also run against the Stripe test API by `npm run test:integration` (see `docs/integration-tests.md` (in the repository, not in the package) in the repository). What a deployment on a real test project showed is in `docs/deployed-run.md` (in the repository, not in the package).

**What the kit creates, and what it does not.** The kit is a package that your own functions call. It creates no function, secret, queue, endpoint, time-to-live policy or security rule; you deploy those (the installation guide shows how, and `node scripts/ttl-policy.mjs command` prints the time-to-live command). At run time the functions you wire write documents to Firestore collections you name and, only through the checkout and Auth functions you wire, create Stripe customers and Checkout sessions in test mode. Removing it deletes nothing: see the uninstall notes in `docs/operations.md`.

## Quality gates

```sh
npm ci && npm run ci
```

`npm run ci` runs lint, the format check, the type check, the knowledge bundle check and its tests, the unit tests with a coverage gate, the build, the package contents and install checks, the security audit (`npm run audit`), the dependency licence check, the secret scan, the empty-file check and the standards checks.

| Gate                       | Threshold                                               |
| -------------------------- | ------------------------------------------------------- |
| Coverage, overall          | 90 percent on statements, branches, functions and lines |
| Coverage, each source file | 60 percent on statements, branches, functions and lines |
| Tests                      | none failed                                             |
| Dependency audit           | no high or critical advisory                            |

A miss on any gate fails the run. `npm run test:emulator` runs the store and sync tests against the Firestore emulator (it needs a Java runtime; see `okf/playbooks/run-the-tests.md` (in the repository, not in the package)). It is not part of `npm run ci`.

## Security and licence

Tests and checks use Stripe test mode only: no live keys, no accounts and no card data. See `SECURITY.md` (in the repository, not in the package) in the repository to report a problem. Apache-2.0: see [LICENSE](LICENSE) and [NOTICE](NOTICE).
