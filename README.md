# stripe-firestore-sync-kit

[![ci](https://github.com/dackers86/stripe-firestore-sync-kit/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/dackers86/stripe-firestore-sync-kit/actions/workflows/ci.yml) [![npm](https://img.shields.io/npm/v/@dacks_developer/stripe-firestore-sync-kit)](https://www.npmjs.com/package/@dacks_developer/stripe-firestore-sync-kit)

> [!IMPORTANT]
> ⚠️ **This is an independent community project.** It is not affiliated with, endorsed by or maintained by Stripe or Google. Stripe, Firebase and Firestore are trademarks of their respective owners.

A Firebase function kit that keeps Stripe and Firestore in sync, for test and live Stripe keys, with the mode read from each key. Installed with the Firebase CLI, it deploys three functions: the Stripe webhook (`stripeWebhook`) and the callable functions that start a Checkout session (`createCheckoutSession`) and a billing portal session (`createPortalSession`) for a signed-in user. The same package holds a library, under `/lib`, for wiring the parts into functions of your own: the webhook handler, the checkout and portal functions, the stores and handlers that write payments, invoices, subscriptions, customers and entitlements to Firestore, and a key guard that reads the mode of each key.

Contributions are welcome; see `CONTRIBUTING.md` (in the repository, not in the package).

The kit works with Stripe test and live keys. Each client reads the mode from its key, and an event or object is used only in that mode. Use a separate Firebase project for test and for live, each with its own Stripe key and webhook signing secret. This is required practice: stored records do not say which mode they came from, so one project must never receive both. The kit does not enforce it.

Not affiliated with or endorsed by Stripe or Google.

## What it supports

| Supported                                                                               | Not supported                                      |
| --------------------------------------------------------------------------------------- | -------------------------------------------------- |
| Stripe test and live keys, secret and restricted, with the mode read from each key      | Events and objects in a mode other than the key's  |
| Firestore as the store, with a memory store for tests                                   | Other databases                                    |
| Cloud Functions for Firebase (`firebase-functions` 7.4.1 or later), Node.js 22 or later | Other hosting platforms                            |
| Stripe API version `2026-12-16.endive` (`STRIPE_API_VERSION`)                           | Events in another API version (logged, not fixed)  |
| Webhooks, hosted Checkout, billing portal, subscriptions, invoices, entitlements        | Card data of any kind: it must never reach the kit |

**Refunds and disputes do not change access.** The kit writes the refund and dispute fields on the payment or invoice record (`refunded`, `amountRefunded`, `fullyRefunded`, `disputed` and the dispute status). It changes no access: payment status, subscription records and entitlements follow only what Stripe reports. Your app must remove access itself, using these fields, when a refund or dispute should end a purchase. Stripe's [refunds](https://docs.stripe.com/refunds) reference describes the refund and dispute events; it does not say how an app should treat access.

## Install

The package is [`@dacks_developer/stripe-firestore-sync-kit`](https://www.npmjs.com/package/@dacks_developer/stripe-firestore-sync-kit) on npm.

The version published under the `next` tag is the one the install lines name. Without a tag, npm installs the `latest` tag, and npm's [install reference](https://docs.npmjs.com/cli/v11/commands/npm-install) says that by default `npm install <pkg>` without a tag installs the `latest` tag. Name the tag in the command to get the version these docs describe.

Install the kit with the Firebase CLI (firebase-tools 15.32.0 or later), in your Firebase project folder:

```sh
firebase functions:kits:install --package @dacks_developer/stripe-firestore-sync-kit@next
```

The kit's page ([docs/function-kit.md](docs/function-kit.md)) says what the command asks for and writes, and the [setup page](docs/function-kit-setup.md) lists the settings and secrets to give the kit before you deploy it.

To use the library in functions of your own instead, install the package in your Firebase `functions/` folder and import it from `@dacks_developer/stripe-firestore-sync-kit/lib`:

```sh
npm install @dacks_developer/stripe-firestore-sync-kit@next
```

It brings `firebase-admin`, `firebase-functions` and `stripe` 23.4.0 or later below 24 as dependencies. The full setup is in the [installation guide](docs/installation-guide.md). To try a change that is not released, see "Try a change in your own project" in [CONTRIBUTING.md](https://github.com/dackers86/stripe-firestore-sync-kit/blob/main/CONTRIBUTING.md).

To see one payment reach Firestore in test mode, follow [first payment in test mode](docs/first-payment-test-mode.md).

## Usage

With the library, your own functions wire the parts. A webhook that keeps invoices in sync:

```ts
import { onRequest } from 'firebase-functions/v2/https';
import { defineSecret } from 'firebase-functions/params';
import { info } from 'firebase-functions/logger';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import {
  createFirestoreErasedStore,
  createFirestoreEventStore,
  createFirestoreInvoiceStore,
  createInvoiceHandlers,
  createInvoiceStripeClient,
  createWebhookFunction,
} from '@dacks_developer/stripe-firestore-sync-kit/lib';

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
      log: (entry) => {
        info(entry);
      },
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

## Configuration

Every parameter, its default and the Stripe and Firebase steps are in the [installation guide](docs/installation-guide.md). What each part does is in [features](docs/features.md). Security rules, recovering missed events, the upstream watcher and uninstalling are in [operations](docs/operations.md). The public pages the code relies on are listed in [sources](docs/SOURCES.md). The flows are also run against the Stripe test API by `npm run test:integration` (see `docs/integration-tests.md` (in the repository, not in the package)).

**What the kit creates, and what it does not.** Deploying an installed kit creates its three functions; the install asks for their settings and secrets. The library creates nothing by itself: it creates no function, secret, queue, endpoint, time-to-live policy or security rule; you deploy those (the installation guide shows how, and `node scripts/ttl-policy.mjs command` (in the repository, not in the package) prints the time-to-live command). At run time the functions you wire write documents to Firestore collections you name and, only through the checkout and Auth functions you wire, create Stripe customers and Checkout sessions in the mode of the key they are given. Removing it deletes nothing: see the uninstall notes in `docs/operations.md`.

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

Tests and checks use Stripe test mode only: no live keys, no accounts and no card data. To report a problem, see `SECURITY.md` (in the repository, not in the package). Apache-2.0: see [LICENSE](LICENSE) and [NOTICE](NOTICE).
