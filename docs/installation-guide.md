# Installation and configuration guide

This guide sets the kit up in a Firebase project against Stripe in test mode. The kit is a package of functions that your own Firebase functions call; it deploys nothing by itself. Two paths use it: this guide, where you write the functions and name the secrets yourself (for example `STRIPE_KEY`), and the [function kit](function-kit.md), where the package deploys its own functions with the names `STRIPE_API_KEY` and `STRIPE_WEBHOOK_SECRET`. Use the names of one path throughout and do not mix them. It works with test and live keys, and the mode comes from the key. The sections below use test mode, and each one says where a live key changes the step. The wiring example in section 5 is type-checked by the repository's sample check, and nothing in the repository deploys it.

Pages and scripts that this guide and the other packaged documents name in code spans, such as `okf/concepts/webhook-handler.md` (in the repository, not in the package) or `scripts/smoke-checkout.mjs` (in the repository, not in the package), are repository files that are not part of the package.

The pages describe `main`. The changelog in the repository lists the changes after the last published version.

To remove the kit and what it wrote, see [Uninstall and clean up](../okf/playbooks/uninstall-and-clean-up.md).

## Before you install

Use a separate Firebase project for test and for live, each with its own Stripe key and webhook signing secret. This is required practice: stored records do not say which mode they came from, so one project must never receive both. The kit does not enforce it. A restricted key is recommended, not required.

| Need                      | Fact                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node.js                   | 22 or later (`engines` in `package.json`). The requirement comes from `firebase-admin` 14, which needs Node 22. The `engines` range applies to every install, whatever `firebase-admin` version the project uses, so a project on `firebase-admin` 12 or 13 also needs Node 22 or later to install this kit. A project that must stay on Node 20 cannot use this version and should upgrade Node first. The kit's CI tests Node 22 and 24 in the `gates` job of `.github/workflows/ci.yml` (in the repository, not in the package); other versions are not tested by the kit. |
| Dependencies              | `firebase-admin` 14.7.0 or later, `firebase-functions` 7.4.1 or later and `stripe` 23.4.0 or later below 24 come with the package. `firebase-functions` is also listed as a peer, but see the next section: with npm the package brings its own copies. The library takes the database and the Auth object you pass in.                                                                                                                                                                                                                                                       |
| Stripe                    | A Stripe account in a sandbox (test mode) with a test secret key (`sk_test_`). The kit's Stripe clients take a secret key (`sk_`) or a restricted key (`rk_`) of either mode and read the mode from the key; they throw on a publishable or malformed key, and never print the value. An event or object is used only when its `livemode` matches that mode, also in the answers the Checkout, portal and payment sheet functions get from Stripe.                                                                                                                            |
| Firebase                  | A Firebase project with Firestore and Cloud Functions for Firebase, and the Firebase CLI.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Pinned Stripe API version | `2026-12-16.endive` (`STRIPE_API_VERSION`). A test fails when a package upgrade moves it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

To install the kit by name as a function kit with the Firebase CLI, see [the function kit setup page](function-kit-setup.md). The table above is the requirement for both. In a script or a CI job, where nobody can answer a prompt, use the non-interactive form:

```sh
firebase functions:kits:install --package @dacks_developer/stripe-firestore-sync-kit@next --force --no-configure
```

`--force` accepts the confirmation prompts and `--no-configure` skips the parameter prompts. Set `FUNCTION_DEFAULT_REGION` before you deploy, as the setup page explains.

Node.js 26 is in Preview for Cloud Functions deploys. The [Firebase CLI release notes](https://firebase.google.com/support/release-notes/cli) say, under version 15.37.0 (18 Nov 2026): "Added support for the Node.js 26 runtime (Preview) for Cloud Functions". The kit's checks run on Node 22 only; the kit does not test Node 26.

**Warm functions.** A minimum number of instances keeps a function's instances ready, which reduces cold starts: "Setting a minimum number of instances reduces cold starts of your application." The [Firebase functions tips page](https://firebase.google.com/docs/functions/tips), says so. The [Firebase functions documentation](https://firebase.google.com/docs/functions/manage-functions), also says: "A minimum number of instances kept running incur billing costs at idle rates." The kit does not set a minimum on any function; set it in your own function options if you want warm instances, and check the cost first.

### What the shrinkwrap file means

The published package carries an `npm-shrinkwrap.json`, which pins the exact versions of `stripe`, `firebase-admin` and `firebase-functions` that the kit was tested with. What that means depends on the package manager:

- **npm** installs the pinned versions inside the kit's own `node_modules` folder, so your project can hold a second copy of each, next to the one you use yourself. The version ranges above and the `firebase-functions` peer entry do not decide what the kit loads. The function kit starts the default Firebase app in the copy it uses, because an `initializeApp()` in your own code starts it in another copy. The library entry (`./lib`) takes the database and the Auth object you pass in, which come from your own copy.
- **Yarn** ignores the file and picks versions inside the ranges, which may differ from the tested ones. For another package manager, read its own documentation on how it treats this file.
- **A fix in a dependency** reaches npm users only when the kit publishes again, because the file pins the tree, unless you set a newer version yourself with npm `overrides`.

## 1. Stripe Dashboard

1. Switch the Dashboard to the sandbox (test mode) and find the test secret key on the API keys page (https://dashboard.stripe.com/apikeys). Keys in a sandbox start with `sk_test_`. [^stripe-keys]
2. Create the webhook endpoint (see step 3) and note its signing secret, which starts with `whsec_`. A signing secret belongs to one endpoint, not to the account. With the function kit, the endpoint can only be created after the first deploy: see [first deploy](function-kit-setup.md#first-deploy).
3. For `invoice.upcoming`: Stripe sends it a number of days before a renewal that is set under **Upcoming renewal events** in the billing settings. The documentation names the setting and gives no default number of days. It is not sent for invoices that are sent by email (`collection_method=send_invoice`). [^stripe-sub-webhooks]
4. For entitlements and the catalogue: create the products, prices and, if you use them, entitlement features in the sandbox. The kit only reads them.

### Restricted key permissions

A restricted key gets `None`, `Read` or `Write` for each resource, the default is `None`, `Write` includes `Read`, and reading calls need `Read` while calls that create, change or delete need `Write` ([restricted keys](https://docs.stripe.com/keys/restricted-api-keys)). The calls below are read from the kit's code. The access column applies that rule to them; no restricted key has been tried with the kit, and the names the Dashboard uses for the resources were not checked.

Give a key only the rows of the parts you use. A function that uses several parts needs all their rows.

| Part and client                                                                    | Calls the kit makes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Access to give                                                                                                                                        | Checked      |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| Checkout, and the customer made on sign-up: `createStripeClient`                   | `customers.create`, `customers.retrieve` for a deleted customer, `customers.update` (only to set an empty email), `customers.search` (only after Stripe refuses to make a customer again, see the buyer's email), `subscriptions.list`, `checkout.sessions.create`, and for subscriptions `checkout.sessions.list`, `checkout.sessions.expire`, `checkout.sessions.update`, and only with `cancelAbandonedAfterMinutes` `subscriptions.retrieve`, `paymentIntents.retrieve`, `invoices.voidInvoice`                                                                                                                                                                                  | Customers write; Subscriptions read; Checkout Sessions write; and only with `cancelAbandonedAfterMinutes` also PaymentIntents read and Invoices write | Not verified |
| Price check (`assertSupportedPrices`) and catalogue: `createCatalogueStripeClient` | `products.retrieve`, `products.list`, `prices.retrieve`, `prices.list`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Products read; Prices read                                                                                                                            | Not verified |
| Customer portal: `createPortalStripeClient`                                        | `billingPortal.sessions.create`, `customers.retrieve` for a deleted customer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Customer portal write; Customers read                                                                                                                 | Not verified |
| Payment sheet: `createPaymentSheetStripeClient`                                    | `customers.create`, `customers.retrieve` for a deleted customer, `customers.update` (only to set an empty email), `customers.search` (only after Stripe refuses to make a customer again, see the buyer's email), `prices.retrieve`, `ephemeralKeys.create`, `paymentIntents.create`, `paymentIntents.retrieve`                                                                                                                                                                                                                                                                                                                                                                      | Customers write; Prices read; Ephemeral keys write; PaymentIntents write                                                                              | Not verified |
| Subscription sheet: `createSubscriptionSheetStripeClient`                          | `customers.create`, `customers.retrieve` for a deleted customer (with `automaticTax` also for the address), `customers.update` (only to set an empty email), `customers.search` (only after Stripe refuses to make a customer again, see the buyer's email), `prices.retrieve`, `ephemeralKeys.create`, `subscriptions.list`, `subscriptions.retrieve`, `subscriptions.create`, `checkout.sessions.list`, `checkout.sessions.expire`, `checkout.sessions.update`, and to end a lost group race, or an unpaid subscription with `endUnpaidForAnotherPrice`, `paymentIntents.retrieve`, `invoices.voidInvoice`, and `subscriptions.cancel` for a trial subscription made in an overlap | Customers write; Prices read; Ephemeral keys write; Subscriptions write; Checkout Sessions write; PaymentIntents read; Invoices write                 | Not verified |
| Subscription sync: `createStripeSubscriptionSource`                                | `subscriptions.retrieve`, with the customer expanded                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Subscriptions read; Customers read                                                                                                                    | Not verified |
| Payments: `createPaymentStripeClient`                                              | `paymentIntents.retrieve`, `customers.retrieve` (only when `customerMetadata` is set), and `checkout.sessions.retrieve` for an order with nothing to pay                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | PaymentIntents read, Checkout Sessions read, Customers read                                                                                           | Not verified |
| Checkout session events and confirmation: `createSessionStripeClient`              | `checkout.sessions.retrieve`, and `customers.retrieve` for the session events when `customerMetadata` is set                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Checkout Sessions read, and Customers read with `customerMetadata`                                                                                    | Not verified |
| Refunds and disputes: `createFlagStripeClient`                                     | `charges.retrieve`, `refunds.retrieve`, `disputes.retrieve`, `invoicePayments.list`, and the payment and invoice reads of the two rows for them                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Charges read; Refunds read; Disputes read; Invoices read; PaymentIntents read                                                                         | Not verified |
| Invoices: `createInvoiceStripeClient`                                              | `invoices.retrieve`, `customers.retrieve` (only when `customerMetadata` is set), `invoices.createPreview`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Invoices write if you subscribe to `invoice.upcoming` (the preview sends data), else Invoices read; Customers read                                    | Not verified |
| Entitlements: `createEntitlementsStripeClient`                                     | `customers.retrieve`, `entitlements.activeEntitlements.list`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Customers read; Entitlements read                                                                                                                     | Not verified |
| Customer records: `createCustomerRecordsStripeClient`                              | `customers.retrieve`, `customers.listTaxIds`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Customers read, tax IDs included                                                                                                                      | Not verified |
| Backfill and queued replay: `createStripeEventsApi`                                | `events.list`, and `events.retrieve` for the queued replay                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Events read                                                                                                                                           | Not verified |
| Erasure and the user-deleted handler: `createErasureStripeClient`                  | `customers.retrieve`, `customers.search`, `checkout.sessions.list`, `checkout.sessions.expire`, `subscriptionSchedules.list`, `subscriptionSchedules.cancel`, `subscriptions.list`, `subscriptions.cancel`, and `customers.del` for the optional customer deletion                                                                                                                                                                                                                                                                                                                                                                                                                   | Customers read (write for the customer deletion); Checkout Sessions write; Subscription Schedules write; Subscriptions write                          | Not verified |

When a permission is missing, Stripe answers with an error that says which one to add ([restricted keys](https://docs.stripe.com/keys/restricted-api-keys)). The kit does not log that message: a function answers `upstream_rejected`, and a webhook logs `processing_failed` with the class and code of the error. Try each part in a sandbox with the restricted key before using the same permissions live.

## 2. Secrets

Store the Stripe test key, the endpoint signing secret and the erasure key as function secrets and read them inside the function. The erasure key is a random value of at least 16 characters that you make up (for example the output of `openssl rand -hex 16`); it names the marks of erased users, and the handlers and the erasure must share it:

```
firebase functions:secrets:set STRIPE_KEY
firebase functions:secrets:set STRIPE_WEBHOOK_SECRET
firebase functions:secrets:set ERASED_MARK_KEY
```

These names are for this path. The function kit stores its secrets under other names (`STRIPE_API_KEY`, `STRIPE_WEBHOOK_SECRET`, `ERASED_MARK_KEY`, each prefixed by the instance); follow [its setup page](function-kit-setup.md) for those and do not reuse the commands above.

Bind each secret to the functions that use it with the `secrets` option and call `.value()` only inside the function. After changing a secret, deploy the functions that use it again. [^firebase-config-env] Never put either value in source, in a log, or in a file in the repository.

**A Stripe client you build yourself must carry its mode.** Build clients with the kit's factories (`createStripeClient` and the other `create...StripeClient` functions): they set the mode from the key. A client that names no mode counts as test mode. It refuses live-mode events and answers (the webhook answers 400 `live_event_refused`, and Checkout, the portal and the payment sheets refuse a live answer with `live_mode_refused`). But it accepts test-mode events and answers even when the key behind it is live. So do not use a client without a mode with a live key.

## 3. The webhook endpoint

The endpoint is an HTTPS function whose url Stripe calls. In the Dashboard, open the Webhooks tab in Workbench, choose **Create an event destination**, choose **Your account**, choose the **Snapshot** payload (the kit reads snapshot events, not thin events), select the event types below, choose **Webhook endpoint** as the destination type and enter the function's url. [^stripe-webhooks] The signing secret is shown on the endpoint's page.

**Time limits.** The kit's own webhook function (`stripeWebhook` of the function kit) has a time limit of 60 seconds, and so do its two callables (`createCheckoutSession` and `createPortalSession`). The Checkout, portal and both payment sheet clients (`createStripeClient`, `createPortalStripeClient`, `createPaymentSheetStripeClient`, `createSubscriptionSheetStripeClient`) give each try 10 seconds and retry twice, like the handler clients below, so a user does not wait 80 seconds for one try. A Checkout call makes several Stripe calls and can still run past 60 seconds when Stripe is slow; the app should treat a timeout as a failed call and try again. For a function you write yourself, set `timeoutSeconds` in its options ([Firebase: set timeout and memory allocation](https://firebase.google.com/docs/functions/manage-functions#set_timeout_and_memory_allocation)) and choose it with the Stripe calls in mind. The kit's handler Stripe clients (`createPaymentStripeClient`, `createFlagStripeClient`, `createSessionStripeClient`, `createInvoiceStripeClient`, `createEntitlementsStripeClient`, `createCatalogueStripeClient`, `createCustomerRecordsStripeClient` and `createStripeSubscriptionSource`) give each try of a call 10 seconds and retry twice, so one call ends within about 30 seconds plus the pauses between tries; Stripe's own library waits 80 seconds a try unless told otherwise ([Stripe Node configuration](https://github.com/stripe/stripe-node#configuration)). A handler that makes several calls can still take longer than one call, so keep the function's limit above what your slowest handler needs. A delivery that does not get an answer in time is sent again by Stripe ([Stripe webhooks](https://docs.stripe.com/webhooks)), and the handlers are safe to repeat.

**Why the kit uses snapshot events.** Stripe recommends thin events for event destinations, and says snapshot events are still the right choice when an integration "needs a point-in-time view of the object or needs to see which fields changed without making another API call". [^stripe-upgrades-page] The kit needs that point-in-time view: it reads the object as it was when the event happened, to keep the newer state and to skip an older event. A thin event carries its id, its type and a link to the object, not the object or the fields that changed, and fetching the object returns its latest state, not its state at the event time. [^stripe-thin-migration] So the kit stays on snapshot events. Stripe has published no retirement date for snapshot events. A thin-event entry point is not planned; it would be a separate change, made only if Stripe publishes such a date.

**The API version.** Stripe sends an endpoint's events in the API version set on that endpoint. Set it to the kit's pinned version when the endpoint is created, with the Dashboard or with the `api_version` parameter of `POST /v1/webhook_endpoints`. [^stripe-webhook-create] The version of an existing endpoint is not a parameter of the update call, so replace the endpoint in this order:

1. Create a new endpoint with the pinned version and the same events, and copy its signing secret.
2. Set the signing secret the functions hold to the new endpoint's secret, and deploy the functions that use it again. From this point the function checks every delivery against the new secret.
3. Disable the old endpoint in the Dashboard.

Between steps 1 and 2, the deliveries to the new endpoint are answered `400 no_match`, because the function still checks them against the old secret, and the old endpoint still works: do step 2 at once. Between steps 2 and 3, each delivery from the old endpoint is answered `400 no_match`, because it is signed with the old secret. These lines are expected. Stripe retries the failed deliveries, and the new endpoint receives the same events, so nothing is lost while the retries last. The lines stop when the old endpoint is disabled. [^stripe-versioning] An event with a different `api_version` is still processed and logged as `api_version_mismatch`.

To avoid those lines, give the function both signing secrets for the time between steps 1 and 3: `endpointSecret` takes a list of up to five (`[newSecret, oldSecret]`), and a request signed with any secret of the list is accepted. With the function kit, put both secrets in `STRIPE_WEBHOOK_SECRET`, separated by a space. After step 3, set the single new secret again and deploy. A request signed with a secret that is not in the list is still refused with `400 no_match`.

**Events to enable.** Enable exactly the types of the parts you use. The webhook records any other type as skipped.

| Part                                              | Event types                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Payments (`createPaymentHandlers`)                | `payment_intent.succeeded`, `payment_intent.processing`, `payment_intent.payment_failed`, `payment_intent.canceled`, `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`                                                                                                                                                                                                                                                                                                                                 |
| Checkout sessions (`createSessionHandlers`)       | `checkout.session.expired`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Refund and dispute flags (`createFlagHandlers`)   | `charge.refunded`, `charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed`, and with a Stripe client that can fetch a refund (`createFlagStripeClient` can) `refund.created`, `refund.updated`, `refund.failed` and `charge.refund.updated`                                                                                                                                                                                                                                                                                                        |
| Subscription sync (`createSubscriptionHandlers`)  | `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `customer.subscription.paused`, `customer.subscription.resumed`, `customer.subscription.trial_will_end`, `customer.subscription.pending_update_applied`, `customer.subscription.pending_update_expired`, `invoice.paid`, `invoice.payment_failed`, `invoice.finalization_failed`, `invoice.finalized`                                                                                                                                 |
| Invoices (`createInvoiceHandlers`)                | `invoice.paid`, `invoice.payment_failed`, `invoice.finalized`, `invoice.payment_action_required`, `invoice.voided`, `invoice.marked_uncollectible`, `invoice.upcoming`                                                                                                                                                                                                                                                                                                                                                                                                 |
| Entitlements (`createEntitlementHandlers`)        | `entitlements.active_entitlement_summary.updated`, `customer.deleted`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Catalogue (`createCatalogueHandlers`)             | `product.created`, `product.updated`, `product.deleted`, `price.created`, `price.updated`, `price.deleted`                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Customer records and tax IDs                      | You add it: `createCustomerRecordHandlers({ stripe: createCustomerRecordsStripeClient(key), customers: createFirestoreCustomerRecordStore(db) })` added to the registry; the tax ID events are handled when the Stripe client has `taxIds.list`, which `createCustomerRecordsStripeClient` does; the customer events then also list the tax IDs and write them with the customer fields (a failed list call answers 500 with nothing written), and a tax ID event writes only to a customer record that already exists (otherwise it is skipped as `unknown_customer`) |
| Customer records (`createCustomerRecordHandlers`) | `customer.created`, `customer.updated`, `customer.deleted`, `customer.tax_id.created`, `customer.tax_id.updated`, `customer.tax_id.deleted`                                                                                                                                                                                                                                                                                                                                                                                                                            |

**Entitlements and a deleted customer.** Stripe says deleting a customer cancels its subscriptions ([delete a customer](https://docs.stripe.com/api/customers/delete)). The entitlement handlers then empty the features stored for that customer, in every record that names it (up to 10,000; with more the delivery fails), and mark each `customerDeleted`, so add `customer.deleted` to the webhook endpoint. Records written before this are emptied only when such an event, or a summary event for the customer, arrives: for a customer deleted earlier, resend the event or empty the record yourself.

`invoice.paid` and `invoice.payment_failed` belong to both the subscription sync and the invoice handlers, so join the registries with `composeHandlers(...)`: the event is recorded once and every handler runs.

**An invoice whose user id is only on the Stripe customer is not stored.** The invoice handlers read the user id from the subscription metadata on the invoice and nowhere else, so `firebaseUid` in the customer's metadata is not used, although the subscription sync does use it. The skip has the code `no_user_id`. The webhook handler, or the worker in the queued flow, writes it to its `log` function: as `handler_skipped` when another composed handler applies the event, and as `skipped` when none does (always for `invoice.upcoming`, which the sync does not handle). The line holds the code, the event id and the event type only. Without a `log` function nothing is logged. To have such invoices stored, put the user id into the subscription metadata, as the Checkout function does.

With the queued flow the endpoint answers before any handler runs, and a worker function takes the job from your queue. Firebase's Cloud Tasks integration can be that queue (`onTaskDispatched` from `firebase-functions/tasks` for the worker, `getFunctions().taskQueue(name).enqueue(data)` from `firebase-admin/functions`); retry settings are set per queue. [^firebase-task-functions] Set them on the worker (`retryConfig` of `onTaskDispatched`, for example `{ maxAttempts: 6, minBackoffSeconds: 10, maxBackoffSeconds: 300, maxDoublings: 3 }`): on the deployed test project a queue on its defaults (3 attempts, minimum backoff 0.1 seconds) ran all three attempts of a failing job within about one second, so a fault that lasts a few seconds left the record `queued` for good. Google's pages give "Maximum task size 1 MiB" (quotas) and "The maximum task size is 100KB" (creating a task), which conflict, and say that a task name deduplicates for up to 24 hours after the task is deleted. [^cloud-tasks-quotas] Limits of the queued flow: handler effects are at least once (a crash after the handler and before the record is completed runs the handler again on the retry, and Cloud Tasks itself can run a task twice), so handlers must be safe to run again; and a job that the queue loses after the endpoint answered 200 is not redelivered by Stripe, so the queue must be durable. A job that used up its retries is not run again by the queue, and its record stays `queued` until `createQueuedEventReplay` (below) puts it back on the queue.

**Queued processing sample.** The endpoint, the queue and the worker together. The function name in `taskQueue(...)` is the name of the worker export:

```ts
import { onRequest } from 'firebase-functions/v2/https';
import { onTaskDispatched } from 'firebase-functions/tasks';
import { defineSecret } from 'firebase-functions/params';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getFunctions } from 'firebase-admin/functions';
import {
  createEventWorker,
  createFirestoreErasedStore,
  createFirestoreEventLedger,
  createFirestoreSubscriptionStore,
  createQueuedWebhookHandler,
  createStripeSubscriptionSource,
  createSubscriptionHandlers,
  stripeKeyMode,
  type QueuedEvent,
} from '@dacks_developer/stripe-firestore-sync-kit/lib';

const stripeKey = defineSecret('STRIPE_KEY');
const webhookSecret = defineSecret('STRIPE_WEBHOOK_SECRET');
const erasedKey = defineSecret('ERASED_MARK_KEY'); // 16 or more characters; the erasure uses the same one

initializeApp();

export const stripeWebhook = onRequest(
  { secrets: [stripeKey, webhookSecret] },
  async (req, res) => {
    const endpoint = createQueuedWebhookHandler({
      endpointSecret: webhookSecret.value(),
      mode: stripeKeyMode(stripeKey.value()),
      ledger: createFirestoreEventLedger(getFirestore()),
      queue: {
        enqueue: (job) => getFunctions().taskQueue('stripeWorker').enqueue(job),
      },
    });
    // The signature is checked over the unmodified bytes: pass `rawBody`, never `body`.
    const answer = await endpoint({
      method: req.method,
      headers: req.headers,
      rawBody: req.rawBody,
    });
    res.status(answer.status).json(answer.body);
  },
);

export const stripeWorker = onTaskDispatched<QueuedEvent>(
  {
    secrets: [stripeKey, erasedKey],
    retryConfig: { maxAttempts: 6, minBackoffSeconds: 10, maxBackoffSeconds: 300, maxDoublings: 3 },
  },
  async (request) => {
    const db = getFirestore();
    const worker = createEventWorker({
      ledger: createFirestoreEventLedger(db),
      handlers: createSubscriptionHandlers({
        erased: createFirestoreErasedStore(db, { key: erasedKey.value() }),
        source: createStripeSubscriptionSource(stripeKey.value()),
        store: createFirestoreSubscriptionStore(db),
      }),
    });
    await worker(request.data); // a throw makes the queue run the job again
  },
);
```

**Replay of records that stay queued.** The task queue tries a job as often as its retry settings allow (`retryConfig`, such as `maxAttempts`)[^firebase-task-functions]; after the last try the record stays `queued`. `createQueuedEventReplay` finds such records, fetches each event from Stripe again by its id (the ledger keeps no event body) and puts it on the queue again, the same job the endpoint enqueues. Run it on a schedule, beside the sample above:

```ts
import { onSchedule } from 'firebase-functions/scheduler';
import { defineSecret } from 'firebase-functions/params';
import { getFirestore } from 'firebase-admin/firestore';
import { getFunctions } from 'firebase-admin/functions';
import {
  createFirestoreEventLedger,
  createQueuedEventReplay,
  createStripeEventsApi,
} from '@dacks_developer/stripe-firestore-sync-kit/lib';

const stripeKey = defineSecret('STRIPE_KEY');

export const stripeQueuedReplay = onSchedule(
  { schedule: 'every 60 minutes', secrets: [stripeKey] },
  async () => {
    const replay = createQueuedEventReplay({
      ledger: createFirestoreEventLedger(getFirestore()),
      queue: {
        enqueue: (job) => getFunctions().taskQueue('stripeWorker').enqueue(job),
      },
      events: createStripeEventsApi(stripeKey.value()),
      minAgeMinutes: 60,
    });
    await replay();
  },
);
```

Set `minAgeMinutes` longer than the queue's retries can take, so a job the queue still retries is left alone; a replay that overlaps a retry records nothing twice, because the worker skips an event that is already finished. Stripe keeps events for 30 days, so an older record cannot be replayed and stays `queued` (`replay_unavailable`). The Firestore ledger reads at most 1,000 queued records per run, without a composite index, and replays the oldest of those that are old enough.

Use the same `handlers` registry as for the inline webhook. The identity that enqueues needs the `cloudtasks.tasks.create` permission and permission to use the task's service account, and the identity that calls the worker needs `cloudfunctions.functions.invoke`; see [IAM Permissions](https://firebase.google.com/docs/functions/task-functions#iam-permissions) on Firebase's task queue page. [^firebase-task-functions] The sample keeps the default region.

What runs on the emulators: a check of the repository runs this endpoint and worker against the Firestore emulator, with `getFunctions()` replaced by a stand-in that keeps the job and hands it to the worker. The queue itself is not run by that check. Firebase's page says that task queue functions are exposed as HTTP functions in the Local Emulator Suite; it does not say whether the Admin SDK `enqueue` call works there. [^firebase-task-functions]

The webhook function needs the unmodified request body as `rawBody` on the request. A request without it is refused with 400 (`missing_raw_body`). The Firebase pages read for this guide do not mention `rawBody`; check that your runtime provides it.

### Linking Stripe objects to a user

Each Stripe object that the kit stores for a user carries the user's Firebase Auth id in its metadata, under `firebaseUid`. Without it the kit cannot tell whose object it is, so it records nothing for that object and still answers 200, with the skip code shown below.

| Object           | Who sets `firebaseUid`                                                                                   | Without it                                                                                                    |
| ---------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Customer         | The kit: the checkout function sets it on the customer it creates                                        | The customer event is skipped with `no_user_id`                                                               |
| Checkout session | The kit: the checkout function sets it on the session metadata                                           | The expired-session record is skipped with `no_user_id`                                                       |
| PaymentIntent    | The kit: the payment sheet sets it on the intent                                                         | The payment record is skipped with `no_user_id`; refund and dispute flags are read from the intent's metadata |
| Subscription     | The kit: the subscription sheet sets it; the sync reads it from the subscription, then from its customer | The subscription is skipped with `no_uid`                                                                     |
| Invoice          | Not set by the kit. The invoice handler reads it from the subscription metadata on the invoice only      | The invoice is skipped with `no_user_id` (see the note above)                                                 |

Objects created outside the kit, for example in the Stripe Dashboard, need `firebaseUid` set by you: on the object itself, or for a subscription on its customer. The kit does not set it on invoices or on objects it did not create.

**A purchase stays on the user id it was made with.** The kit stores a purchase under the id of the signed-in user at the time of the checkout, and it never moves it to another id. If your app lets a user start as a guest (an anonymous Firebase account) and later end up with a different id, for example by signing in to an account that already exists, the purchase made as a guest stays on the guest id. Whether the id is kept when a guest account is upgraded is described on the [Firebase page for anonymous sign-in](https://firebase.google.com/docs/auth/web/anonymous-auth); the kit does not change it. Moving a purchase to the new id is your own step: see [moving existing customers](#moving-existing-customers).

Not verified: whether Stripe copies a subscription's metadata onto its invoices. The kit reads only the subscription metadata that is present on the invoice, and it does not check that copy.

### Moving existing customers

An app that already has Stripe customers and subscribers starts with an empty mapping and no subscription records: a user's first Checkout would make a second customer, and the user's access would not show until Stripe sends the next event for each subscription, which can be a month or a year away. Move them in with a one-off script, in this order, on a test key first. Nothing is written for a pair until the checks in step 1 pass:

1. **Check before you write.** For each pair, skip a user who was erased, retrieve the customer and look at it first. Stop, and write nothing for this pair, if the customer is deleted, if the customer comes back without a metadata object, if its metadata `firebaseUid` already names another user, or if `store.get(uid)` already records another customer for the user. Look at that user by hand. Use the plain Stripe library client for these calls, created with the API version the kit pins (`STRIPE_API_VERSION`), as in the first lines of the script. The kit's own client (`createStripeClient`) does not work here: its `customers.retrieve` answers only whether the customer is deleted, so the metadata check could never see another user's id, and it has no `customers.update`.
2. **Seed the mapping.** Only then record the customer with `store.putIfAbsent(uid, customerId)`. The first writer wins and the call answers the id that is recorded, so an answer that differs from yours means another process got there first: stop.
3. **Set the user id on the customer.** Put `firebaseUid` in the customer's metadata (see [linking Stripe objects](#linking-stripe-objects-to-a-user)) when it has none. The sync reads the user id from the subscription, then from its customer.
4. **Load every subscription of every status.** List the customer's subscriptions with `status: 'all'`, because Stripe's list leaves out canceled subscriptions otherwise ([list subscriptions](https://docs.stripe.com/api/subscriptions/list)), and send each through the subscription handler you already deploy. The handler takes only the subscription id from the event and fetches the state from Stripe, so a small event that names the id is enough. The claims hook, if you pass one, runs for each write. Running the script again changes nothing, and a newer stored state is kept.
5. **Load the entitlements.** For each customer you moved, send one `entitlements.active_entitlement_summary.updated` event that names the customer to the entitlement handler you deploy, as in step 4. The handler reads the customer id from the event and fetches the active entitlements from Stripe. Without this step, `stripeEntitlements` has no record for a customer until Stripe reports a change to that customer's entitlements, so an app that gates on the record would refuse a paying user in the meantime. Invoice and payment history starts at the install: the move does not load past invoices or payments, so those records begin with the events Stripe sends after it.

A stopped pair leaves no mapping and no metadata behind, so you can fix your records and run the script again.

**If a wrong link was made earlier** (a user was linked to a customer that belongs to someone else), the mapping is only one of the places that name the user. The customer's metadata, the stored subscription records and the user's claims name them too, so undo all of them, in this order:

1. Remove the mapping with `store.remove(uid)`. Both kit stores have it, and Stripe is not touched.
2. Set `firebaseUid` on the wrong customer to the user who really owns it. Do the same on any of its subscriptions whose own metadata names the wrong user, because the subscription's metadata is read before the customer's. Do not just clear it: when a subscription has no user id, the sync keeps the user already stored for the same customer, so the old record would stay.
3. Send each subscription of that customer through the subscription handler again (the loop in step 4). The stored record moves to the real owner, and the claims hook, if you pass one, runs for the real owner and for the user it left, so the wrong user's access is worked out again.
4. Run the script again for the first user with the right customer.

**If the customer belongs to no user of yours**, the kit has no step that deletes a stored subscription record or a claim, and clearing the user id is not enough alone: the wrong `firebaseUid` is still in Stripe, so the next event for the customer's subscriptions would write the record again and bring the access back. For this case only, do these three things in this order:

1. Clear `firebaseUid` on the customer and on each of its subscriptions: send the key with an empty string as the value, which makes Stripe remove it ([Stripe metadata](https://docs.stripe.com/metadata)).
2. Delete every stored subscription document of that customer, by hand in the Firebase console or with the Admin SDK: query the subscription collection (`stripeSubscriptions`, unless you set another name) for `customerId` equal to the customer id, and delete each document it finds, whoever the document names.
3. Remove only the kit's claim from the wrong user: read the user's claims, delete the key that `claimName` names, and set the others back, because setting claims replaces them all.

Do step 1 first. A document that is deleted while the metadata still names the user is written again by the next event.

Take the pairs of user and customer from your own records. **Never match a user to a customer by email address alone:** an address is not proof of who owns the account, and a wrong match gives a stranger's subscription to a user. The kit does not look customers up for you.

```js
// A one-off script. `pairs` comes from your own records: [{ uid, customerId }].
// `store` is your customer store, `erased` your erased-user store and `handlers` the registry
// your webhook already uses. `stripe` is the plain Stripe library client, not the kit's:
//   import Stripe from 'stripe';
//   import { STRIPE_API_VERSION } from '@dacks_developer/stripe-firestore-sync-kit/lib';
//   const stripe = new Stripe(testSecretKey, { apiVersion: STRIPE_API_VERSION });
const counts = { moved: 0, stopped: 0, subscriptions: 0 };
for (const { uid, customerId } of pairs) {
  if (await erased.isErased(uid)) {
    counts.stopped += 1; // an erased user is not brought back
    continue;
  }
  const customer = await stripe.customers.retrieve(customerId);
  if (
    customer.deleted !== true &&
    (customer.metadata === null || typeof customer.metadata !== 'object')
  ) {
    counts.stopped += 1; // no metadata to check: do not write without it
    continue;
  }
  const named = customer.deleted === true ? undefined : customer.metadata.firebaseUid;
  const recorded = await store.get(uid);
  if (
    customer.deleted === true || // the customer is gone
    (named !== undefined && named !== uid) || // the customer names another user
    (recorded !== undefined && recorded !== customerId) // the user has another customer
  ) {
    counts.stopped += 1; // nothing has been written for this pair
    continue;
  }
  if ((await store.putIfAbsent(uid, customerId)) !== customerId) {
    counts.stopped += 1; // another process recorded a different customer first
    continue;
  }
  if (named === undefined) {
    await stripe.customers.update(customerId, { metadata: { firebaseUid: uid } });
  }
  for await (const subscription of stripe.subscriptions.list({
    customer: customerId,
    status: 'all',
    limit: 100,
  })) {
    await handlers['customer.subscription.updated']({
      id: `evt_move_${subscription.id}`,
      type: 'customer.subscription.updated',
      livemode: subscription.livemode,
      data: { object: { id: subscription.id } },
    });
    counts.subscriptions += 1;
  }
  counts.moved += 1;
}
console.log(counts); // numbers only: do not log user or customer ids
```

Pass the same erased-user store to the handlers as always. Check one user in the Firebase console before you run the whole list. Finding the customer of a user automatically is a separate design, not part of the kit.

**Other documents that still name the wrong user.** A user who was linked to the wrong customer can read more than the subscription record: under the rules a signed-in client reads its own invoice and payment documents too, and the entitlements document of the wrong user is stale data that your own server code may still read. After the steps above, check these three collections for the wrong user and the customer:

- **Entitlements** (`stripeEntitlements`, the document of the wrong user). When the customer moves to another user, the kit empties the earlier user's document the next time it applies an entitlements summary for the customer; to make that happen now, send one `entitlements.active_entitlement_summary.updated` event that names the customer to the handler you deploy, as in step 4. If the customer belongs to no user of yours, delete the wrong user's document by hand.
- **Invoices** (`stripeInvoices`): delete the documents of the wrong user that have the customer's id as `customerId`. A document without `customerId` that you cannot place by its subscription: look at it by hand.
- **Payments** (`stripePayments`): delete the documents of the wrong user that have the customer's id as `customerId`, and look by hand at any without one.

Deleting a payment or invoice document of the wrong user does not touch Stripe.

## 4. Firestore rules and the time-to-live policy

Copy the entries of `firestore.rules` (shipped with the package) into your rules and deploy them. [^firestore-rules] A signed-in client may read its own payment, invoice, subscription and customer record documents and may write nothing; the event records and the customer mapping are closed to clients; everything else is denied. The kit writes with the Admin SDK, which bypasses the rules. The collections `stripeCheckoutSessions`, `stripeEntitlements`, `stripeProducts` and `stripePrices` fall under the final deny.

**Your own rules add to these.** Firestore grants a request when any rule allows it, and `if false` in the kit's entries does not override a rule in your file. Before you merge, search your rules for `{document=**}` and for any `allow` not tied to a named collection, and narrow it: a wide allow lets a signed-in client read `stripeCustomers` or write a `stripeSubscriptions` document. See [rules structure](https://firebase.google.com/docs/firestore/security/rules-structure).

Event records carry `expiresAt`. Without a time-to-live policy they are kept for ever. Create it once:

```
gcloud firestore fields ttls update expiresAt --collection-group=stripeEvents --enable-ttl --database='(default)' --project=<project id>
```

`node scripts/ttl-policy.mjs check --project <project id>`, a script of the kit's repository that is not in the package, reports whether it is active. See [Data model and retention](../okf/concepts/data-model.md).

## 5. Wiring

```ts
import { onRequest } from 'firebase-functions/v2/https';
import { defineSecret } from 'firebase-functions/params';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import {
  composeHandlers,
  createFirestoreErasedStore,
  createFirestoreEventStore,
  createFirestoreSubscriptionStore,
  createFirestoreInvoiceStore,
  createStripeSubscriptionSource,
  createInvoiceStripeClient,
  createSubscriptionHandlers,
  createInvoiceHandlers,
  createWebhookFunction,
} from '@dacks_developer/stripe-firestore-sync-kit/lib';
import { info } from 'firebase-functions/logger';

const stripeKey = defineSecret('STRIPE_KEY');
const webhookSecret = defineSecret('STRIPE_WEBHOOK_SECRET');
const erasedKey = defineSecret('ERASED_MARK_KEY'); // 16 or more characters; the erasure uses the same one

initializeApp();

export const stripeWebhook = onRequest(
  { secrets: [stripeKey, webhookSecret, erasedKey] },
  (req, res) => {
    const db = getFirestore();
    const erased = createFirestoreErasedStore(db, { key: erasedKey.value() });
    const handlers = composeHandlers(
      createSubscriptionHandlers({
        erased,
        source: createStripeSubscriptionSource(stripeKey.value()),
        store: createFirestoreSubscriptionStore(db),
      }),
      createInvoiceHandlers({
        erased,
        stripe: createInvoiceStripeClient(stripeKey.value()),
        invoices: createFirestoreInvoiceStore(db),
      }),
    );
    return createWebhookFunction({
      endpointSecret: () => webhookSecret.value(),
      store: createFirestoreEventStore(db),
      log: (entry) => {
        info(entry);
      },
      handlers,
    })(req, res);
  },
);
```

The checkout function calls `createCheckoutSession` with the signed-in user's id from the platform's verified auth context, never from the request data. The Auth trigger and the optional parts follow in step 6.

**Checkout function sample.** The function below takes the user id from the verified sign-in and the price, a return url and the user's own cancel url from the request. It answers each refusal of `createCheckoutSession` with a Firebase error code, and on success it returns only the Checkout url. The function does no rate limiting. It passes `erased`, the store of erased users, so that a user who was erased and still holds a sign-in token is refused with `user_erased` (see [a sign-in token from before the erasure](user-erasure.md#a-sign-in-token-from-before-the-erasure)); the function lists the erasure key in its `secrets`.

```ts
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { defineSecret } from 'firebase-functions/params';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import {
  createCheckoutSession,
  createFirestoreCustomerStore,
  createFirestoreErasedStore,
  createStripeClient,
  type CheckoutErrorCode,
} from '@dacks_developer/stripe-firestore-sync-kit/lib';

const stripeKey = defineSecret('STRIPE_KEY');
const erasedKey = defineSecret('ERASED_MARK_KEY'); // the same secret the erasure and the webhook function use

initializeApp();

type FunctionsCode =
  'unauthenticated' | 'invalid-argument' | 'failed-precondition' | 'unavailable' | 'aborted';

/** How each refusal of the kit is answered. The Record makes the compiler check that every refusal has an answer. */
const ANSWER: Record<CheckoutErrorCode, FunctionsCode> = {
  unauthenticated: 'unauthenticated',
  user_erased: 'failed-precondition',
  invalid_request: 'invalid-argument',
  url_not_allowed: 'invalid-argument',
  price_not_allowed: 'failed-precondition',
  price_not_supported: 'failed-precondition',
  already_subscribed: 'failed-precondition',
  session_conflict: 'aborted',
  payment_pending: 'failed-precondition',
  invalid_price_options: 'failed-precondition',
  live_mode_refused: 'failed-precondition',
  mode_mismatch: 'failed-precondition',
  upstream_error: 'unavailable',
  upstream_rejected: 'failed-precondition',
};

export const createCheckout = onCall({ secrets: [stripeKey, erasedKey] }, async (request) => {
  const data = request.data as {
    priceId?: unknown;
    successUrl?: unknown;
    cancelUrl?: unknown;
  } | null;
  const checkout = createCheckoutSession({
    stripe: createStripeClient(stripeKey.value()),
    store: createFirestoreCustomerStore(getFirestore()),
    erased: createFirestoreErasedStore(getFirestore(), { key: erasedKey.value() }),
    prices: { price_REPLACE_ME: 'subscription' },
    successUrls: ['https://app.example.com/checkout/done'],
    cancelUrls: ['https://app.example.com/checkout/cancel'],
  });
  const result = await checkout({
    uid: request.auth?.uid,
    priceId: data?.priceId,
    successUrl: data?.successUrl,
    cancelUrl: data?.cancelUrl,
  });
  if (!result.ok) throw new HttpsError(ANSWER[result.code], result.code);
  return { url: result.url };
});
```

## 6. Optional parts

| Part                                                  | Passed in as                                                                                                                                                                                                                                                                                                                                                                       | Off unless                                    |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| Checkout                                              | `createCheckoutSession({ stripe: createStripeClient(key), store, prices, successUrls, cancelUrls })`                                                                                                                                                                                                                                                                               | you create it                                 |
| Customer store on Firestore                           | `store: createFirestoreCustomerStore(db)` in checkout and in the Auth handler (`createMemoryCustomerStore` is for tests: it forgets everything at restart)                                                                                                                                                                                                                         | you pass it; the mapping is closed to clients |
| Customer on user creation (Preview)                   | `onUserCreated(createCustomerOnUserCreated({ stripe, store }))` from `firebase-functions/identity`                                                                                                                                                                                                                                                                                 | you wire it                                   |
| Customer on user deletion (Preview)                   | `onUserDeleted({ retry: true }, createCustomerOnUserDeleted({ store, stripe }))` from `firebase-functions/identity`; cancels the subscriptions, then removes the mapping. Keep `retry: true`: a dropped event leaves the user billed                                                                                                                                               | you wire it                                   |
| Claims                                                | `afterWrite: createSubscriptionClaims({ auth: getAuth(), subscriptions: subscriptionStore })` in `createSubscriptionHandlers`                                                                                                                                                                                                                                                      | you pass `afterWrite`                         |
| Refunds and disputes on subscription invoices         | `createFlagHandlers({ ..., invoiceFlags: createFirestorePaymentFlagStore(db, { collection: 'stripeInvoices' }) })`; `createFlagStripeClient` then finds the invoice of the payment. Without it such an event is skipped as `no_user_id`: a subscription invoice's payment has no payment document, and only the invoice (with the user id of its subscription) can carry the flags |
| Entitlements                                          | `createEntitlementHandlers({ stripe: createEntitlementsStripeClient(key), entitlements: createFirestoreEntitlementStore(db) })` added to the registry                                                                                                                                                                                                                              | you add it                                    |
| Catalogue                                             | `createCatalogueHandlers({ stripe: createCatalogueStripeClient(key), catalogue: createFirestoreCatalogueStore(db) })`, one-off `syncCatalogue(...)`, and `catalogue: createCatalogueLookup(store)` in the checkout config                                                                                                                                                          | you add it                                    |
| Backfill                                              | `createBackfill({ events: createStripeEventsApi(key), process: createEventProcessor(webhookConfig), types })`, run by a function of yours                                                                                                                                                                                                                                          | you run it                                    |
| Refund and dispute flags, checkout sessions, payments | `createFlagHandlers`, `createSessionHandlers`, `createPaymentHandlers`, each with its Stripe client (`createFlagStripeClient`, `createSessionStripeClient`, `createPaymentStripeClient`) and Firestore store                                                                                                                                                                       | you add them                                  |
| Queued processing                                     | `createQueuedWebhookHandler({ endpointSecret, ledger: createFirestoreEventLedger(db), queue })` as the endpoint and `createEventWorker({ ledger, handlers })` inside the queue's function, with the same `handlers` registry                                                                                                                                                       | you wire it                                   |
| Customer portal                                       | `createPortalSession({ stripe: createPortalStripeClient(key), store, returnUrls })`, in a function of yours (sample below)                                                                                                                                                                                                                                                         | you create it                                 |

**Customer portal.** `createPortalSession` gives a signed-in user a link to the Stripe billing portal for their own customer. It reads the customer from the store and never creates one, so a user who has not been through Checkout or a payment sheet is refused with `no_customer`. Before use, choose in the Stripe Dashboard what customers may do, for test mode and live mode separately ([Integrate the customer portal](https://docs.stripe.com/customer-management/integrate-customer-portal), read 26 Nov 2026). Stripe's pages say a session without a named configuration uses the default one; they do not say what happens when none has been saved. The user id comes from the verified sign-in, never from the request data:

```ts
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { defineSecret } from 'firebase-functions/params';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import {
  createFirestoreCustomerStore,
  createFirestoreErasedStore,
  createPortalSession,
  createPortalStripeClient,
} from '@dacks_developer/stripe-firestore-sync-kit/lib';

const stripeKey = defineSecret('STRIPE_KEY');
const erasedKey = defineSecret('ERASED_MARK_KEY'); // the same secret the erasure and the webhook function use

initializeApp();

export const openPortal = onCall({ secrets: [stripeKey, erasedKey] }, async (request) => {
  const data = request.data as { returnUrl?: unknown } | null;
  const portal = createPortalSession({
    stripe: createPortalStripeClient(stripeKey.value()),
    store: createFirestoreCustomerStore(getFirestore()),
    erased: createFirestoreErasedStore(getFirestore(), { key: erasedKey.value() }),
    returnUrls: ['https://app.example.com/account'],
  });
  const result = await portal({ uid: request.auth?.uid, returnUrl: data?.returnUrl });
  if (!result.ok) throw new HttpsError('failed-precondition', result.code);
  return { url: result.url };
});
```

The session link is short-lived: send the user to it at once, and do not store or log it. The function does no rate limiting.

The trigger functions are imported from `firebase-functions/identity`, the path in the code sample of Firebase's Authentication triggers page; its text calls the same subpackage `firebase-functions/v2/identity`, so use the path that matches your `firebase-functions` version. The library entry imports nothing from `firebase-functions`; the installed function kit does, for its parameters, triggers and logger.

**The Auth user-created trigger is in Preview** in Firebase: no service level and no deprecation policy, delivery at least once, no event for a first sign-in with a custom token, and a failed invocation is not retried unless retry is enabled. The checkout function creates the customer when it is missing, so nothing depends on the trigger. [^firebase-auth-events] The user-deleted trigger is in Preview too, and it does matter for billing: **turn retry on for it** (`onUserDeleted({ retry: true }, ...)`, the `retry` option of a 2nd gen function as Firebase's retries page shows it for another trigger). [^firebase-function-retries] Without retry, one failed run (Stripe or the store unavailable at that moment) drops the event, and the deleted user stays billed, because nothing else cancels their subscriptions: the Auth user is gone, but the mapping and the subscriptions stay. The same happens when a fault lasts longer than the retry window, and when many users are deleted at once with the Admin SDK (`deleteUsers`), which does not fire the trigger: those users' mappings stay and their billing goes on until you end it by hand. Delete users one at a time if the trigger should fire for each. The kit's handler first expires the open Checkout Sessions of the user's customer and cancels its subscription schedules and subscriptions at once, with no final invoice and no refund. **This cannot be undone**; `cancelSubscriptions: false` leaves Stripe as it is, and the user then goes on being billed. It then removes the customer mapping, and leaves payment, invoice, subscription and entitlement records and the Stripe customer. [^firebase-manage-users] See [Customer on user creation](../okf/concepts/auth-customer.md).

**Refunds and disputes do not change access.** The kit writes the refund and dispute fields on the payment or invoice record (`refunded`, `amountRefunded`, `fullyRefunded`, `disputed` and the dispute status). It changes no access: payment status, subscription records and entitlements follow only what Stripe reports. Your app must remove access itself, using these fields, when a refund or dispute should end a purchase. Stripe's [refunds](https://docs.stripe.com/refunds) reference describes the refund and dispute events; it does not say how an app should treat access.

**Claims.** The hook sets one custom claim per user, `subscription` by default, to `true` or a plan name when the subscription status is in `activeStatuses`, and removes it otherwise. It keeps the user's other claims and refuses to write more than 1000 bytes in total. The claims are read and written back as a whole without a precondition, so a write by another process between the two can drop a claim; see `okf/concepts/claims-and-entitlements.md` (in the repository, not in the package). [^firebase-claims] A subscription whose payment collection is paused keeps its status in Stripe, so by default it keeps the claim; set `pausedCollection` to `not_entitled` to remove the claim while collection is paused, and the claim returns when collection resumes. [^stripe-pause-payment]

### What to gate on

| Gate on                                                                         | Where it can be read                                                                                         | How fresh it is                                                                                                                                          |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The claim, `subscription` unless you set `claimName`                            | In the ID token, so in your rules as `request.auth.token` and in your app and server code [^firebase-claims] | Set after the subscription record is stored. An ID token keeps its old value until it is refreshed, within an hour, or at once after `getIdToken(true)`. |
| The subscription record, `stripeSubscriptions`                                  | A signed-in client reads its own (the shipped rules); your server reads any with the Admin SDK               | As fresh as the last event the kit stored. It is the first thing written.                                                                                |
| The entitlement record, `stripeEntitlements/{uid}`                              | Your server only: the shipped rules close it to every client                                                 | Follows only what Stripe reports in `entitlements.active_entitlement_summary.updated`.                                                                   |
| A check on your server: the record read with the Admin SDK, or a call to Stripe | Your server                                                                                                  | As fresh as the read.                                                                                                                                    |

Grant on the record or the claim when a short delay is fine. For anything that must stop at once when a subscription ends, read the record or ask your server: a token that was issued before the end still carries the claim. A claim is a hint for rules and the UI, not the only check for something that cannot be taken back.

With `plans` set, the claim is the plan name when a subscribed price is listed there, and `true` otherwise, so a rule written for `true` no longer matches users on a listed price but still matches the others. A rule for a claim that is `true`:

```
match /premium/{doc} {
  allow read: if request.auth != null && request.auth.token.subscription == true;
}
```

A rule for a plan name (the name is the value in `plans`):

```
match /premium/{doc} {
  allow read: if request.auth != null && request.auth.token.subscription in ['pro', 'team'];
}
```

Use the name of your own claim if you set `claimName`. The function kit sets no claim: see [the function kit](function-kit.md#firestore-rules).

## 7. Parameters

Every default and range below is the value in the code. A bad value throws a `TypeError` or `RangeError` when the part is created; the messages never contain a secret. A name column in code font is the option's name. `now`, where a part takes it, is a clock that tests replace.

These take a `log` option: `createWebhookHandler`, `createWebhookFunction`, `createEventProcessor`, `createQueuedWebhookHandler`, `createEventWorker`, `createQueuedEventReplay`, `createCheckoutSession`, `createEmbeddedCheckoutSession`, `createCheckoutConfirmation`, `createPortalSession`, `createPaymentSheet`, `createSubscriptionSheet`, `createCustomerOnUserCreated`, `createCustomerOnUserDeleted`, `createDeletedUsersCheck`, `createSubscriptionHandlers`, `createUnlinkedAttachHandlers`, `attachUnlinkedSubscriptions`, `createSubscriptionClaims`, `createUserClaimsRefresh` and `createUserErasure`. No other part takes one: in particular the invoice, payment, session, refund and dispute, entitlement, catalogue and customer record handler factories have none, and what they skip is logged by the webhook handler or the worker. A `log` function receives fixed codes, the Stripe event id and type, and for a subscription its Stripe subscription id. It never receives a key, a secret or personal data. Keep the logs access-controlled, because the ids identify Stripe objects. The functions that check a configuration (`defineCheckoutConfig` and the other `define...Config` functions) accept the same option as the part they check.

### Settings that must match

Some settings have to be the same value in several places. The kit does not compare them, so a place that differs fails without an error. Give each setting one value and use it in every place listed.

| Setting              | Must be the same in                                                                                                                                                                                                                                                                                                                                                                                                                         | What happens when one place differs                                                                                                                                                                                                                                                       |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `customerMetadata`   | the Checkout, payment sheet and subscription sheet configs; `createCheckoutConfirmation` (its `sync` option); `createCustomerOnUserCreated`; `createCustomerRecordHandlers`; `createSubscriptionHandlers`; `attachUnlinkedSubscriptions` and `createUnlinkedAttachHandlers`; `createInvoiceHandlers`, `createPaymentHandlers` and `createEntitlementHandlers`; `createFlagHandlers`; `createSessionHandlers`; `createUserErasure`           | A customer made by a function without the setting lacks the entries, so the handlers skip its events as `not_own_customer`, and the erasure does not act on a customer that only a stored record names.                                                                                   |
| `priceGroups`        | the Checkout config, the subscription sheet config and `createSessionHandlers`                                                                                                                                                                                                                                                                                                                                                              | Without the groups in Checkout or the subscription sheet, a user can hold two prices of one group. Without them in `createSessionHandlers`, an expired session gives back the claim of one price only, so the other prices of the group stay claimed and the user does not get the trial. |
| `customerMapping`    | The store the Checkout config records customers in, given as `customerMapping` to `createInvoiceHandlers`, `createPaymentHandlers`, `createEntitlementHandlers`, `createFlagHandlers`, `createSessionHandlers`, `createCustomerRecordHandlers`, `createSubscriptionHandlers`, `createCheckoutConfirmation` (in its `sync` option), `attachUnlinkedSubscriptions` and `createUnlinkedAttachHandlers` (the same store; each needs `get` only) | An old customer that a handler does not find in the mapping is skipped as `not_own_customer`, and its events store nothing.                                                                                                                                                               |
| `customerEmail`      | The Checkout config and the payment and subscription sheet configs                                                                                                                                                                                                                                                                                                                                                                          | A customer that a config without the function makes has no email from the kit, so Checkout is not prefilled for it.                                                                                                                                                                       |
| `automaticTax`       | Checkout tax, set per price in `options` (or `AUTOMATIC_TAX` in the function kit), and the subscription sheet config                                                                                                                                                                                                                                                                                                                        | Tax is calculated in one flow and not the other, so a price can be taxed on the web and sold without tax in the app. With the sheet option on and no address on the customer, the app's subscription is refused with `tax_location_invalid`.                                              |
| `publicMetadataKeys` | The display catalogue given as `display` to `createCatalogueHandlers` and `syncCatalogue`, and the one the scheduled refresh (`refreshDisplayCatalogue`) uses                                                                                                                                                                                                                                                                               | A refresh, handler or sync without the same keys rebuilds the document without them, so published metadata is removed or differs between places.                                                                                                                                          |

### Queued webhook (`createQueuedWebhookHandler` and `createEventWorker`)

The queued endpoint takes the same `endpointSecret`, `toleranceSeconds`, `ttlDays`, `maxBodyBytes` and `apiVersion` as the webhook above, with the same validation and defaults, and the options below instead of `store` and `handlers`.

| Option              | Label        | Description                                                                                                                                                                                                                                | Validation                                                      |
| ------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------- |
| `ledger`            | Event ledger | The two-step record, from `createFirestoreEventLedger(db)` (collection `stripeEvents` by default, the same name rules as the other stores) or `createMemoryEventLedger()` for tests. Use it instead of the event store for the collection. | must provide `reserve`, `status` and `complete`                 |
| `queue`             | Queue        | Where the job goes; yours. It must accept one event more than once, deliver a job again after the worker threw, and resolve only when the job is safely queued.                                                                            | must provide `enqueue`                                          |
| `handlers` (worker) | Handlers     | One handler per event type, as for the webhook.                                                                                                                                                                                            | an object of functions                                          |
| `mode`              | Mode         | For the queued endpoint, which has no handlers: set `stripeKeyMode(key)` for a live key (default test). The worker takes it from its handlers.                                                                                             | `live` or `test`; a mode that differs from the handlers' throws |

`createQueuedEventReplay` takes the same `ledger` and `queue`, and the options below. One run answers how many records it found, enqueued, found finished meanwhile, could not fetch from Stripe (`unavailable`), refused, failed on, and gave up (`givenUp`); a refused, unavailable or failed record stays `queued`. A record whose event Stripe no longer has, or returns with another id or type, 5 times is no longer listed and stays `queued`; the operations guide says how to find and clear such records.

| Option          | Label         | Description                                                                                                                      | Validation                     | Default |
| --------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | ------- |
| `events`        | Events source | Fetches an event by id: `createStripeEventsApi(key)` with the key of the worker's handlers. An event of another mode is refused. | must provide `retrieve`        | none    |
| `minAgeMinutes` | Minimum age   | A record is replayed only once it was received this long ago.                                                                    | a whole number from 1 to 43200 | 60      |
| `maxEvents`     | Records a run | The most records one run replays, oldest first; a later run takes the rest. Raise it to clear a backlog faster.                  | a whole number from 1 to 1000  | 100     |

### Webhook (`createWebhookHandler`, and `createWebhookFunction` with a different `endpointSecret`)

| Option             | Label                | Description                                                                                                                                                                   | Validation                                                                                                                               | Default                                   |
| ------------------ | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `endpointSecret`   | Signing secret       | The endpoint's `whsec_` secret. For the function, a string or a function that returns it, read per request.                                                                   | matches `whsec_` plus 8 to 200 characters of `A-Za-z0-9_+/=-`; a function that throws or returns another value gives 500 `misconfigured` | none                                      |
| `store`            | Event store          | Where each event is recorded once.                                                                                                                                            | must provide `runOnce`                                                                                                                   | none                                      |
| `toleranceSeconds` | Signature age        | Seconds between the signing time and now that are accepted.                                                                                                                   | whole number from 1 to 3600                                                                                                              | 300                                       |
| `ttlDays`          | Record retention     | Days an event record is kept before `expiresAt` allows deletion.                                                                                                              | whole number from 1 to 365                                                                                                               | 30                                        |
| `maxBodyBytes`     | Body limit           | Largest accepted body, checked before any signature work.                                                                                                                     | whole number from 1 to 16777216                                                                                                          | 1048576                                   |
| `apiVersion`       | Expected API version | The version events should carry.                                                                                                                                              | `YYYY-MM-DD` with an optional `.name` of 1 to 40 characters of `a-z0-9_`                                                                 | `2026-12-16.endive`                       |
| `handlers`         | Handlers             | One handler per event type.                                                                                                                                                   | an object of functions                                                                                                                   | none (every event is recorded as skipped) |
| `mode`             | Mode                 | The mode of the events to accept. The kit's handlers carry the mode of their client, so set it only for handlers of the app: `stripeKeyMode(key)`. Without either it is test. | `live` or `test`; a mode that differs from the handlers' throws                                                                          |

### Stores on Firestore

Each takes the database and an options object. The collection name must start with a letter, then up to 99 letters, digits, `_` or `-`.

| Store                                                                             | Option                                         | Default                           |
| --------------------------------------------------------------------------------- | ---------------------------------------------- | --------------------------------- |
| `createFirestoreEventStore(db, …)`                                                | `collection`                                   | `stripeEvents`                    |
| `createFirestoreCustomerStore(db, …)`                                             | `collection`                                   | `stripeCustomers`                 |
| `createFirestoreErasedStore(db, …)`                                               | `key` (required), `previousKeys`, `collection` | `stripeErasedUsers`               |
| `createFirestoreTrialStore(db, …)`                                                | `collection`                                   | `stripeTrials`                    |
| `createFirestoreSubscriptionStore(db, …)`                                         | `collection`                                   | `stripeSubscriptions`             |
| `createFirestoreUnlinkedStore(db, …)`                                             | `collection`, `ttlDays`                        | `stripeUnlinkedSubscriptions`, 90 |
| `createFirestorePaymentStore(db, …)` and `createFirestorePaymentFlagStore(db, …)` | `collection` (use the same name for both)      | `stripePayments`                  |
| `createFirestoreSessionStore(db, …)`                                              | `collection`                                   | `stripeCheckoutSessions`          |
| `createFirestoreInvoiceStore(db, …)`                                              | `collection`                                   | `stripeInvoices`                  |
| `createFirestoreEntitlementStore(db, …)`                                          | `collection`                                   | `stripeEntitlements`              |
| `createFirestoreCatalogueStore(db, …)`                                            | `productsCollection`, `pricesCollection`       | `stripeProducts`, `stripePrices`  |
| `createFirestoreCustomerRecordStore(db, …)`                                       | `collection`                                   | `stripeCustomerRecords`           |

### Checkout (`createCheckoutSession`)

| Option                        | Label                        | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Validation                                                                                                                                                                                                                        | Default                          |
| ----------------------------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| `stripe`                      | Stripe client                | From `createStripeClient(secretKey)`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | must provide `customers.create` and `checkout.sessions.create`; a publishable or malformed key throws                                                                                                                             | none                             |
| `store`                       | Customer store               | The user-to-customer mapping.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | must provide `get` and `putIfAbsent`                                                                                                                                                                                              | none                             |
| `prices`                      | Price allowlist              | Each price id the kit may sell, with its mode.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | at least one entry unless a catalogue is given; ids match `price_` plus 1 to 200 characters of `A-Za-z0-9_`; mode is `payment` or `subscription`                                                                                  | none                             |
| `catalogue`                   | Catalogue                    | A synced catalogue that can sell a price the allowlist lacks. The allowlist wins.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | must provide `lookup`                                                                                                                                                                                                             | none                             |
| `successUrls`, `cancelUrls`   | Return pages                 | Exact urls Stripe may send the customer to. The first is the default.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | non-empty list; `https` (`http` only for `localhost`, `127.0.0.1` or `[::1]`); no credentials, no fragment                                                                                                                        | none                             |
| `taxIdCollection`             | Tax ID collection            | Asks Checkout to collect a tax ID for every session: `optional` does not require one, `if_supported` requires one when collection is supported for the billing country. Checkout can then replace the name and address stored on the customer (`customer_update`). Never read from the request.                                                                                                                                                                                                                                                                                          | `optional` or `if_supported`; anything else is a `TypeError`                                                                                                                                                                      | off (nothing is sent)            |
| `taxRates`                    | Tax rates per price          | Tax rate ids keyed by price id, sent as `tax_rates` on the line item. A request that carries tax rates is refused with `invalid_request`.                                                                                                                                                                                                                                                                                                                                                                                                                                                | price ids to lists of 1 to 10 ids (`txr_...`); not on a price that has `automaticTax`                                                                                                                                             | no                               |
| `options`                     | Options per price            | Checkout options for the sessions of individual prices, keyed by price id (from the allowlist or the catalogue). Each is off unless set and none can come from the request. See the next table.                                                                                                                                                                                                                                                                                                                                                                                          | an object of price ids to option objects; an unknown option name or a value an option does not allow is a `TypeError`                                                                                                             | none                             |
| `quantities`                  | Quantities per price         | Whole number of each line item, keyed by price id, chosen by the server. A price without an entry is one. The request cannot set it.                                                                                                                                                                                                                                                                                                                                                                                                                                                     | whole number from 1 to 10000 per price id                                                                                                                                                                                         | one                              |
| `priceGroups`                 | Prices held as one           | Named groups of two or more subscription price ids, for example a monthly and a yearly price: holding any price of a group answers a checkout for another price of it with `already_subscribed`. A price is in one group at most; a price in no group is unchanged. The Stripe account is not changed.                                                                                                                                                                                                                                                                                   |
| `trials`                      | Trial store                  | Remembers which user has had the trial of which price. Needed when a price sets `trialDays`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | must provide `claim` and `releaseClaim`; a `trialDays` option without it is a `TypeError`                                                                                                                                         | none                             |
| `customerEmail`               | Email of a new customer      | A function that gets the user id and answers the email address for a customer the kit is about to create, or nothing. Stripe then prefills it in Checkout. It is asked only when a customer is made, and the kit sets the email with an update after the customer exists, only when the customer has no email: a customer that exists keeps its email. The kit never uses an email to find or link a customer.                                                                                                                                                                           | a function, otherwise a `TypeError`; an answer that is not an email address (one `@`, a dot in the domain, no space, at most 512 characters), or a function that fails, is answered with `upstream_error` before Stripe is called | none                             |
| `sessionLifetimeMinutes`      | Session lifetime             | How long a Checkout session stays open, sent as `expires_at` on every session this function creates, hosted or embedded. Never read from the request. Stripe accepts 30 minutes to 24 hours after the session is made, so the kit keeps a few seconds of margin at both ends.                                                                                                                                                                                                                                                                                                            | whole number of minutes, 30 to 1440; anything else is a `TypeError`                                                                                                                                                               | off (Stripe's default, 24 hours) |
| `cancelAbandonedAfterMinutes` | Abandoned sheet subscription | Cancels a payment sheet subscription that waits for its first payment once it is this old and its payment still waits for a payment method (never tried, or tried and declined), so that Checkout can sell instead of answering `payment_pending` until Stripe expires it. The first invoice is voided, which makes Stripe expire the subscription, and only after the payment is read again and still has not been started; a payment in progress, one that needs the buyer to act, a paid one, and one that cannot be read are left alone. A free trial and its claim are not touched. | whole number of minutes, 10 to 1380; anything else is a `TypeError`                                                                                                                                                               | off                              |

The request carries `uid` (from the verified auth context; 1 to 128 characters, no control characters, no `/`, not `.`, `..` or `__name__`), `priceId`, and optional `successUrl` and `cancelUrl`. Refusals are `unauthenticated`, `invalid_request`, `price_not_allowed`, `price_not_supported`, `already_subscribed`, `url_not_allowed`, `invalid_price_options`, `session_conflict`, `payment_pending`, `user_erased`, `upstream_error`, `live_mode_refused` and `mode_mismatch`. `already_subscribed` carries the status of the held subscription (`active`, `trialing`, `past_due`, `unpaid`, `paused` or `incomplete`) as `status` in the library result and as `details.status` of the function's error, so an app can send a user whose payment is failing to the billing portal. `user_erased` needs the optional `erased` store: see [a sign-in token from before the erasure](user-erasure.md#a-sign-in-token-from-before-the-erasure).

**One payable session per user and subscription price.** For a subscription price the function reads the user's sessions and subscriptions in Stripe before it makes a session ([list sessions](https://docs.stripe.com/api/checkout/sessions/list), [expire a session](https://docs.stripe.com/api/checkout/sessions/expire), read 26 Nov 2026). An open session for the same request is handed out again. An open session for another request (other return urls or other settings) is expired and replaced, and takes its trial with it. While an open session of the price is less than a minute old and is not the single one asked for, nothing is expired and nothing is handed out: the answer is `session_conflict`. The app should then wait a short while and call again (after a minute the older session is replaced); it should not treat the answer as a failed purchase. A user who holds the subscription, or whose payment for it is still processing, gets `already_subscribed`. Calls that arrive together get the one same session or a refusal. If Stripe cannot be read or a session cannot be expired, the answer is `upstream_error` and no new session is handed out. A session that was made just before such a failed read is left open and is not handed out; the next call finds it. Every page of both lists is read. The sessions are those of the last 48 hours only: a session can be paid for 24 hours at most, so an older one is expired or complete, and a complete one shows in the subscriptions. A customer with 10,000 or more subscriptions to the price, or as many sessions in two days, is refused with `upstream_error`. The Stripe client needs `checkout.sessions.list`, `expire` and `update`, and a new session takes about a second longer.

**Prices held as one.** Without `priceGroups` the rule above is per price, so a monthly and a yearly price of one product are two subscriptions that one user could hold. Put them in a group (`priceGroups: { plan: ['price_monthly', 'price_yearly'] }`) and the function reads the subscriptions of every price of the group: one that is held, or whose first payment is being processed, answers a checkout for any other price of the group with `already_subscribed` or `payment_pending`, and an open session of another price of the group is expired like an open session of the same price. Stripe also has a setting that limits a customer to one subscription ([limit customers to one subscription](https://docs.stripe.com/payments/checkout/limit-subscriptions)); the kit does not change it, and this guide does not say whether it applies to sessions made for a customer that the function sets. With `trials` set, a trial is taken once for the whole group: the function checks and writes the claim of every price of the group together, so a user who had the trial of one price of the group gets no trial on another price of it, and a claim stored earlier for any one price of the group counts. A group whose prices have no claim gives one trial. A session that expires unused gives the claim of the whole group back when `createSessionHandlers` gets the same `priceGroups`. The subscription sheet function holds the prices of a group as one too, so give it the same `priceGroups` as the checkout function. Another price of the group that is held, or is trialing, answers it with `already_subscribed`; one that waits for its first payment answers `payment_pending`, for up to 23 hours (a user who closed the sheet of one price without paying cannot choose another price of the group until then, so the app should offer the first price again); a trial that waits for its card counts as held until it ends. It does not reuse a subscription of another price, and it does not end one that an earlier call made. When two sheets for two prices of the group are opened at once, each call may make a subscription and then see the other; a call that finds another price waiting for its first payment ends the one it made itself (the first invoice is voided, and only while that payment has not been started), answers `payment_pending`, and the next try goes through. It never ends a subscription it reused, one a repeated request handed to it, or one whose payment has started. A call that made a subscription and then finds that a repeated request for the same price was handed the same one can still end it, so a sheet may need to be asked for again. An ending that fails is skipped, and the subscription then expires as before. A call that made a trial subscription and finds another price waiting cancels it too, while nothing has been started on it, and gives the trial back. A client without `subscriptions.cancelUnpaid` or `subscriptions.cancelTrial` leaves that subscription as it is, as before. It expires an open Checkout session of any price of the group, and the unused trial of that session goes to the new price with the new price's trial days, or is given back when the new price has none.

The one-minute rule compares the clock of your function with the time Stripe stamps on a session. A wrong clock does not lead to a second payable session. A clock that is behind refuses a changed request (`session_conflict`) for longer, by as long as it is behind. A clock that is ahead by more than a minute replaces a session that was only just handed out, whose page then shows that it expired.

**An abandoned sheet subscription.** By default a subscription that the payment sheet made and the buyer never paid keeps Checkout answering `payment_pending` until Stripe expires it, about 23 hours later. With `cancelAbandonedAfterMinutes` Checkout cancels it once it is that old, when its payment still waits for a payment method, and then sells as usual. A buyer who still holds the old sheet and pays after the cancel finds the invoice void and must start again. Needs a Stripe client that reads the first payment and can void its invoice; the kit's own client does. Proven in Stripe test mode: a first payment that still waits for a payment method is voided and the subscription becomes `incomplete_expired`; a subscription with a free trial is left as it is, with its trial claim; a payment that needs the buyer to act is left as it is; and the events Stripe sends after the cancel leave the stored subscription as `incomplete_expired` and the invoice as void, whatever the order or repeat of delivery. In test mode a SEPA Direct Debit payment that is processing makes the subscription `active` with the invoice open, so the state of an incomplete subscription with a processing payment cannot be reached there; what is proven is that nothing is cancelled.

**Which option to use.** The two options handle different unpaid subscriptions, and you can set both.

- Sheet only, one price: set neither. The buyer's next sheet call reuses the waiting subscription and returns its client secret.
- Sheet and Checkout for the same price: set `cancelAbandonedAfterMinutes` in the Checkout config. Checkout then cancels a waiting sheet subscription of that price once it is that old, when Checkout is asked for that price, and can sell.
- A `priceGroups` group with several prices: set `endUnpaidForAnotherPrice: true`, so a buyer who switches price is not held for another price.

**How long a session stays open.** With `sessionLifetimeMinutes` a session expires after that many minutes, and the buyer then sees that the page has expired ([create a session](https://docs.stripe.com/api/checkout/sessions/create), read 28 Dec 2026). A session that is already open keeps the time it was made with: changing the setting does not change it. The setting does not change when an open session of a subscription price is handed out again. For a subscription price the session stays open at least that many minutes and up to ten minutes longer, except that Stripe allows at most 24 hours, so a setting above about 23 hours 50 minutes can end up to ten minutes sooner: the kit fixes the time for each ten-minute period, so that a request repeated in the same period reaches Stripe unchanged and gets the same session.

**The buyer's email.** By default the kit makes the Stripe customer without an email. With `customerEmail` it makes a new customer with the metadata only, then sets the email your function answers, for example the verified email of the Firebase Auth user, with an update ([update a customer](https://docs.stripe.com/api/customers/update), read 28 Dec 2026), and Checkout prefills it. The update is made only when the customer has no email, so an email the buyer or your app set is never overwritten, and a failed update does not stop the checkout: the customer stays without the email and Checkout asks the buyer for one. It is used only when the customer is made; the payment sheet and subscription sheet functions take it too, with the same behaviour, so give them the same function; the sign-in trigger does not take it, so a customer it makes first has no email. When the customer has no valid email, Checkout saves the one the buyer types on the customer ([create a session](https://docs.stripe.com/api/checkout/sessions/create), read 28 Dec 2026), and receipts and failed payment emails then go to that address. The kit does not follow a later change of the email of the Firebase Auth user, so the two can differ. The address belongs to your app: to set or change it, update the customer in your own code with Stripe's update a customer call. Never match a user to a customer by email address (see [moving existing customers](#moving-existing-customers)).

**A changed email and a lost customer link.** The kit creates a user's customer under one idempotency key for that user, so a checkout function and a sign-in trigger can never make two customers for one user, even at the same moment. The create request carries the metadata only and the email goes in a later update, so a changed email does not change the request: when the stored customer of a user is missing, for example its record was deleted, Stripe replays its first answer for the key ([idempotent requests](https://docs.stripe.com/api/idempotent_requests), read 28 Dec 2026), the kit links that customer again, and the new email is set only if the customer has none. A key is kept for about 24 hours. If Stripe still refuses the key because the first request was made with other parameters, the kit searches Stripe for the customer by the metadata it puts on every customer it makes (`firebaseUid` and your `customerMetadata`), never by an email address ([search customers](https://docs.stripe.com/api/customers/search), read 28 Dec 2026), and records that customer for the user, so the checkout goes on. It does this only when the user is not erased, exactly one customer carries exactly that metadata, Stripe has not deleted it, and the search gave all its results. In every other case the checkout answers `upstream_rejected`, nothing is stored and no second customer is made: the search found nothing, found several, failed, or is not available (it needs the key permission `Customers: read`, and Stripe does not offer it in every region). A new customer shows in a search only after some time (about half a minute in a test), so a lookup made right after the customer was created can find nothing. The checkout can go on after the key is no longer kept (about 24 hours), or at once if you restore the stored customer record. The metadata is how the kit knows a customer is its own: use `customerMetadata` when two apps share one Stripe account.

**A one-off price has no such rule.** Every call for a one-off price makes a new Checkout session. Two calls, at the same moment or one after the other, give two sessions that can both be paid, so a buyer can pay twice. The kit leaves this open because buying a one-off price again can be what the buyer wants. In your app, do not start a second call while one is running; where an item may be bought only once, check your own records in your own function before you call.

**Checkout and the subscription payment sheet** do not sell the same price beside each other ([subscription statuses](https://docs.stripe.com/billing/subscriptions/overview), [cancel a subscription](https://docs.stripe.com/api/subscriptions/cancel), read 26 Nov 2026):

- The sheet expires an open Checkout session of the price before and after it makes or reuses its subscription, so a Checkout page handed out a moment earlier then shows that it expired. A session that was paid, or whose payment is processing, answers `already_subscribed`, unless its subscription has ended or was since moved to another price.
- Checkout answers `payment_pending` while a subscription of the price waits for its first payment. **After a payment in the app that was started and left, that lasts until Stripe expires the subscription, up to 23 hours.** The app should offer the payment sheet again, which reuses that subscription, and say so rather than show a failed purchase. The kit does not cancel the unpaid subscription: Stripe's pages say cancelling does not void its invoice.
- If the two are called at the same moment, at most one of them hands out something that can be paid; both may refuse.
- A trial that is still `trialing` with a payment method outstanding answers Checkout with `already_subscribed`, as before.

What can still happen, so that a buyer pays twice:

- Stripe's pages do not say that a list shows a session at once. A session made by another call and not yet listed is not seen.
- Sessions made by an earlier version of the kit, or outside the kit, are not recognised. An earlier session stays payable until it expires, by default after 24 hours.
- A subscription made outside the kit, or by the payment sheet while Stripe's lists do not yet show a session, is not seen.
- If the sheet takes over the trial of a Checkout session and then cannot expire that session, the trial stays claimed and the buyer's next subscription from the sheet has none.
- If a create call ends in a rate limit, a timeout or a server error, the trial stays claimed and the buyer is not offered it again. Stripe may have made the object on an earlier try of the same call, and the kit cannot tell that it did not.
- Two different prices of one product are two subscriptions.

### After the redirect

Stripe sends the buyer to the success page once the payment is made. The kit stores the purchase after that, when Stripe's event reaches the webhook, so the stored document can be missing when the page opens. Stripe holds the redirect for up to 10 seconds while your endpoint answers a `checkout.session.completed` event, and says to trigger fulfilment from the landing page as well ([fulfil orders](https://docs.stripe.com/checkout/fulfillment), read 28 Dec 2026).

- **Do not give access because the success page was opened.** Anyone can open its address.
- **Listen for the stored document.** Listen to the signed-in user's own `stripeSubscriptions` documents (where `uid` is the user) for a subscription, or `stripePayments` documents (where `firebaseUid` is the user) for a one-off payment ([listen to Firestore](https://firebase.google.com/docs/firestore/query-data/listen)). The rules in `firestore.rules` let a user read only their own. Show "confirming your payment" while there is none.
- **Read the price and the quantity.** A new payment document also holds `priceId`, the price that was paid for, and `quantity`, the quantity the kit asked for. Both come from the metadata of the payment, or, for an order with nothing to pay such as one made free by a promotion code (which has no payment), from the metadata of its Checkout Session, and are optional: a payment or an order made before this, or one made outside the kit, has neither. For a Checkout price that sets `adjustableQuantity`, the document has `priceId` but no `quantity`, because the buyer may change it on the Stripe page; read the quantity from the Checkout Session line items ([Checkout Session line items](https://docs.stripe.com/api/checkout/sessions/line_items)) when you need it.
- **Allow about a minute, then say what is going on.** The kit and Stripe give no fixed time. After about a minute, show that the payment is still being confirmed and that the buyer can come back later. Do not show "payment failed": nothing has failed.
- **Gate on the document first, then refresh the token.** The claims hook runs after the document is written. When the document appears, call `getIdToken(true)` and read the claim; if it is not there yet, try again a few seconds later. See [Claims](#claims-createsubscriptionclaims).
- **The session id.** An entry of `successUrls` may hold `{CHECKOUT_SESSION_ID}`, for example `https://app.example/done?session_id={CHECKOUT_SESSION_ID}`; Stripe replaces it with the session id ([custom success page](https://docs.stripe.com/payments/checkout/custom-success-page), read 28 Dec 2026). The request must send the entry exactly as it is listed. The kit does not store sessions and its documents are not keyed by the session id, so use the id to show the buyer their own page, never as proof of payment. To store a new subscription without waiting for the event, see the next part.

#### Confirm the session yourself (optional)

Use `createCheckoutConfirmation` when the success page should not have to wait for the webhook, for example when the app unlocks something as soon as the buyer is back. It takes the session id from your success page, reads the session from Stripe, and stores the subscription that session made by the same steps as a webhook event, `afterWrite` included. When it answers `ok`, the document is stored and the claims hook has run, so call `getIdToken(true)` then. When the webhook writes the same subscription at the very same moment and every try finds the record changed, the function reads the stored record once and answers `ok` if it is stored for this user and this customer (the webhook's own run of the hook may then still be finishing); otherwise it answers `upstream_error`. Keep the webhook: it is still what records renewals, failed payments and cancellations, and purchases whose buyer never returns. Apps that do not create this function are not changed by it. The function kit deploys it only when you ask: set `ENABLE_CONFIRM_CHECKOUT=on` in the instance's `.env` file and deploy again, and the kit adds a callable `confirmCheckoutSession` that takes `{ sessionId }` and answers `{ subscriptionId }`. It has the same sign-in and App Check checks as the other callables, uses the API key, `ERASED_MARK_KEY` and, for payment sessions, `CONFIRM_PAYMENTS`, and no other setting, and answers a refusal as a Firebase `HttpsError` whose message is the fixed code. Unset, or any value but `on`, the deploy creates no such function. To confirm one-off payment sessions with it too, set `CONFIRM_PAYMENTS=on` in the same `.env` file (unset, it is off); the function then answers `{ paymentId }` for a payment session, as [the setup guide](function-kit-setup.md) says. Without `CONFIRM_PAYMENTS=on` it answers `not_a_subscription` for a one-off payment session.

Wrap it in your own callable function. Give `sync` the same `source`, `store`, `erased` and `afterWrite` that your webhook gives `createSubscriptionHandlers`:

```ts
import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { defineSecret } from 'firebase-functions/params';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import {
  createCheckoutConfirmation,
  createFirestoreCustomerStore,
  createFirestoreErasedStore,
  createFirestoreSubscriptionStore,
  createSessionStripeClient,
  createStripeSubscriptionSource,
  createSubscriptionClaims,
} from '@dacks_developer/stripe-firestore-sync-kit/lib';

const stripeKey = defineSecret('STRIPE_KEY');
const erasedKey = defineSecret('ERASED_MARK_KEY'); // the same secret the erasure and the webhook function use

export const confirmCheckout = onCall({ secrets: [stripeKey, erasedKey] }, async (request) => {
  if (getApps().length === 0) initializeApp();
  const db = getFirestore();
  const subscriptions = createFirestoreSubscriptionStore(db);
  const confirm = createCheckoutConfirmation({
    stripe: createSessionStripeClient(stripeKey.value()),
    customers: createFirestoreCustomerStore(db),
    sync: {
      source: createStripeSubscriptionSource(stripeKey.value()),
      store: subscriptions,
      erased: createFirestoreErasedStore(db, { key: erasedKey.value() }),
      afterWrite: createSubscriptionClaims({ auth: getAuth(), subscriptions }),
    },
  });
  const result = await confirm({
    uid: request.auth?.uid,
    sessionId: request.data?.sessionId,
  });
  if (!result.ok) {
    throw new HttpsError(
      result.code === 'unauthenticated' ? 'unauthenticated' : 'failed-precondition',
      result.code,
    );
  }
  return { confirmed: true };
});
```

The user id comes from the verified sign-in. The session must belong to the customer mapped to that user id; an email address is never used, and a session of another customer gets `session_not_found`, as a session that does not exist does. The function does no rate limiting: apply your own, and [App Check](https://firebase.google.com/docs/app-check/cloud-functions) if you use it.

To confirm a one-off payment session too, give `createCheckoutConfirmation` the option `payments`: `{ stripe: createPaymentStripeClient(key), payments: createFirestorePaymentStore(db) }`, with a client in the same mode as the session client. A completed payment session of the user is then stored as the webhook would store its payment, and the call answers `{ ok: true, paymentId }` instead of `subscriptionId`. The payment is read from Stripe again, must carry the signed-in user's id in its metadata, and is not stored for an erased user. A completed session with no PaymentIntent because there was nothing to pay, such as one with a 100% promotion code, is stored as the webhook stores it (a `succeeded` payment of amount 0 under the session id) and answered `{ ok: true, paymentId }` with the session id, when the payment client is `createPaymentStripeClient` (it can fetch a session); a payment client that cannot is answered `not_synced`. Without the option nothing changes: a payment session is answered `not_a_subscription`. `ok` means the payment is stored, not that it is paid: the stored status is what Stripe says at that moment, and it can still be `processing`, so show the buyer the status of the stored payment, not only that the call answered `ok`.

| Refusal                                                   | What it means                                                                 | What the app does                                   |
| --------------------------------------------------------- | ----------------------------------------------------------------------------- | --------------------------------------------------- |
| `unauthenticated`, `user_erased`                          | Nobody is signed in, or the user was erased.                                  | Send to sign-in.                                    |
| `invalid_request`, `session_not_found`                    | No session id, or no such session for this user.                              | Show the account page; do not say a payment failed. |
| `session_not_complete`                                    | The session is open or expired.                                               | Offer to start checkout again.                      |
| `not_a_subscription`                                      | A one-time payment, or a session with no subscription.                        | Listen for the `stripePayments` document.           |
| `not_synced`, `upstream_error`                            | The subscription could not be stored now.                                     | Keep listening; try again later.                    |
| `upstream_rejected`, `live_mode_refused`, `mode_mismatch` | The key lacks a permission, is revoked, or does not match the session's mode. | Fix the configuration.                              |

The key needs Checkout Sessions read and Subscriptions read, plus what your claims hook and source already use.

### Embedded Checkout (`createEmbeddedCheckoutSession`)

For Checkout's [embedded form](https://docs.stripe.com/checkout/embedded/quickstart) in your own page, in place of the hosted page. It takes the Checkout parameters above, with `returnUrls` in place of `successUrls` and `cancelUrls`: the urls Stripe may return the customer to, exact matches only, the first is the default, and `{CHECKOUT_SESSION_ID}` may be part of one. The function takes `uid`, `priceId` and an optional `returnUrl`, and answers `{ ok: true, clientSecret }` or the same refusal codes. Give the client secret only to the signed-in user's page, and do not log or store it. The installed kit's `createCheckoutSession` function answers the hosted page only: wrap this one in your own callable function, with your own sign-in and App Check checks.

### Checkout options per price (`options[priceId]`)

| Option                     | Label                    | Description                                                                                                                                                                                                                                                                                                                                                                                                           | Validation                                                                                                                    | Default                              | Depends on                                                              |
| -------------------------- | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ----------------------------------------------------------------------- |
| `automaticTax`             | Automatic tax            | Sent as `automatic_tax` enabled, with `customer_update` `address` set to `auto`: Checkout then collects the billing address information that tax calculation needs, and can replace the address stored on the customer with it. See `keepCustomerAddress`.                                                                                                                                                            | `true` or `false`                                                                                                             | off                                  | None                                                                    |
| `keepCustomerAddress`      | Keep the stored address  | With `automaticTax`, the address is left out of `customer_update`, so the stored one is not replaced and tax is calculated from it. Stripe refuses the session for a customer without a valid address (the call answers `upstream_rejected`), so use it only for a price whose buyers already have one. With `taxIdCollection` the name can still be replaced.                                                        | `true` or `false`; only with `automaticTax`, not with `saveAddressToCustomer`                                                 | off                                  | `automaticTax` on                                                       |
| `saveAddressToCustomer`    | Save address to customer | Sent as `customer_update` with `address` set to `auto`: Checkout decides whether to update the customer's address in Stripe with details from the session.                                                                                                                                                                                                                                                            | `true` or `false`                                                                                                             | off                                  | None                                                                    |
| `adjustableQuantity`       | Seats                    | Lets the buyer change the quantity in Checkout ([adjustable quantity](https://docs.stripe.com/payments/checkout/adjustable-quantity)). It starts at the quantity in `quantities`, or one, which must be inside the limits. Subscription records keep the quantity Stripe reports; one-off payment records do not hold the quantity the buyer chose.                                                                   | `{ minimum, maximum }`: whole numbers, 1 to 999999, `minimum` below `maximum`; 1 and 99 when left out                         | off                                  | `quantities` for the price, if set: its start must be inside the limits |
| `invoiceCreation`          | Invoice for one-off      | Sends `invoice_creation` enabled, with the user id in the invoice metadata, so Checkout makes an invoice ([receipts and invoices](https://docs.stripe.com/payments/checkout/receipts)). One-off prices only. The invoice handlers record subscription invoices only and skip this one. Stripe may charge a fee for it.                                                                                                | `true` or `false`                                                                                                             | off                                  | A one-off price                                                         |
| `trialWithoutCard`         | No card for the trial    | With `trialDays`: sends `payment_method_collection` `if_required`, so Checkout starts the trial without a payment method, and says what happens if there is still none when it ends ([free trials](https://docs.stripe.com/payments/checkout/free-trials)). `cancel` ends the subscription; `pause` pauses it until a payment method is added, for example in the customer portal. The payment sheet is not affected. | `cancel` or `pause`                                                                                                           | off                                  | `trialDays` on the same price                                           |
| `discount`                 | Discount                 | One discount the server chooses, sent as `discounts`: `{ coupon: 'id' }` or `{ promotionCode: 'promo_...' }` (the id of the promotion code, not the text a customer types). Checkout only. Not with `allowPromotionCodes`. A coupon that Stripe no longer accepts answers `upstream_error`.                                                                                                                           | one coupon or promotion code id                                                                                               | off                                  | None; not with `allowPromotionCodes`                                    |
| `allowPromotionCodes`      | Promotion codes          | Sent as `allow_promotion_codes`.                                                                                                                                                                                                                                                                                                                                                                                      | `true` or `false`                                                                                                             | off                                  | None; not with `discount`                                               |
| `billingAddressCollection` | Billing address          | Sent as `billing_address_collection`.                                                                                                                                                                                                                                                                                                                                                                                 | `auto` or `required`                                                                                                          | off (Checkout's own default applies) | None                                                                    |
| `trialDays`                | Trial days               | Sent as `subscription_data.trial_period_days`. Each user gets a price's trial once; needs the `trials` store.                                                                                                                                                                                                                                                                                                         | whole number from 1 to 730; subscription prices only (a payment price on the allowlist is refused when the config is defined) | off                                  | The `trials` store in the Checkout config                               |

### Customer portal (`createPortalSession`)

| Option          | Label                | Description                                                                    | Validation                                                                                                 | Default                                      |
| --------------- | -------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `stripe`        | Stripe client        | From `createPortalStripeClient(secretKey)`.                                    | must provide `billingPortal.sessions.create`; a publishable or malformed key throws                        | none                                         |
| `store`         | Customer store       | The user-to-customer mapping, read only.                                       | must provide `get`                                                                                         | none                                         |
| `returnUrls`    | Return pages         | Exact urls the portal may send the customer back to. The first is the default. | non-empty list; `https` (`http` only for `localhost`, `127.0.0.1` or `[::1]`); no credentials, no fragment | none                                         |
| `configuration` | Portal configuration | The id of the portal configuration to use, from this config only.              | `bpc_` plus 1 to 200 characters of `A-Za-z0-9_`                                                            | none (Stripe uses the default configuration) |
| `log`           | Log                  | Receives a fixed code for each answer.                                         | a function                                                                                                 | none                                         |

The request carries `uid` (from the verified auth context, with the same rule as Checkout) and an optional `returnUrl`. Refusals are `unauthenticated`, `invalid_request`, `url_not_allowed`, `no_customer`, `user_erased` (only with the [`erased` store](user-erasure.md#a-sign-in-token-from-before-the-erasure)), `upstream_error`, `upstream_rejected`, `live_mode_refused` and `mode_mismatch`.

**The portal's own product list.** The portal takes its products and prices from its configuration in the Stripe Dashboard, not from this kit. The kit's `prices` allowlist, `quantities`, `priceGroups` and trial rules do not apply inside the portal, so a switch that the portal allows is stored as Stripe reports it. Keep the portal's product list equal to the `prices` of your Checkout config, and check it whenever you change one of them.

### Customer on user creation (`createCustomerOnUserCreated`)

| Option   | Label          | Description                                  | Validation                           |
| -------- | -------------- | -------------------------------------------- | ------------------------------------ |
| `stripe` | Stripe client  | Only `customers.create` is used.             | must provide `customers.create`      |
| `store`  | Customer store | The same mapping the checkout function uses. | must provide `get` and `putIfAbsent` |

`customerMetadata` (optional) adds your own [metadata](https://docs.stripe.com/metadata) to each customer the kit creates, beside `firebaseUid`. The Checkout, payment sheet and subscription sheet configs take it too: give all of them the same value, so that two first calls for one user ask for the same customer. It takes at most 49 entries, with keys of 1 to 40 characters without square brackets (not `firebaseUid`) and text values of 1 to 500 characters. Customers that already exist are not changed, so tag them before you switch the setting on (see the order of steps below). The value is set by the server and is the same for every user; a request cannot set it. When two apps share one Stripe account, give the same value to `createCustomerRecordHandlers` too: an event for a customer that lacks the entries is then skipped as `not_own_customer` and writes no record, so one app never keeps a record for the other app's customer. `createInvoiceHandlers`, `createPaymentHandlers` and `createEntitlementHandlers` take the same value and skip the same way: each fetches the customer the object names, one customer fetch for each event, and skips it as `not_own_customer` unless it carries every entry. An object with no customer, and a customer that is gone or deleted, are skipped too, because there is no metadata to check. Records stored before you set it stay until you remove them. `createFlagHandlers` and `createSessionHandlers` take the same value. The session handlers skip an expired session whose customer lacks the entries or is deleted and record nothing. The trial claim is still given back when the session carries a claim id (`trialClaimId`, which the kit's checkout sets): only that claim is freed, so another app's session frees nothing of yours. A session without a claim id frees nothing here. The refund and dispute handlers check the customer only when the payment or invoice has no document yet: they skip instead of waiting or writing, and a document that exists is flagged as before.

**Customers made before the setting.** `customerMapping` (optional, off unless given) saves tagging old customers one by one. Give it the same store you give the Checkout config (it needs `get` only): a customer that the mapping holds for the user named in the customer's own `firebaseUid` metadata counts as yours, also when it lacks the `customerMetadata` entries. It does nothing without `customerMetadata`, and a customer the kit never mapped (for example another app's) still lacks the entries and is skipped as `not_own_customer`. Pass it to the invoice, payment, entitlement, flag, session, customer record and subscription sync handlers. The erasure does not take it and still needs the proof it asked for before. Choose the mapping when every old customer belongs to this app and you can record each one in the store (the move in [moving existing customers](#moving-existing-customers) does this in step 2). Choose tagging when the erasure must act on those customers, because the erasure does not take the mapping.

**Order of steps.** Add the entries to your existing customers in Stripe first ([update a customer](https://docs.stripe.com/api/customers/update), or [tag the mapped customers](operations.md#tag-existing-customers) with a script), then set `customerMetadata` in the configs and deploy. An event for a customer that still lacks the entries is skipped with nothing stored, so adding the entries later does not bring that event back. After a late tag, update each stored subscription in Stripe (for example, set one of its metadata keys), so that its update event reaches the subscription sync again and the customer now passes the check. The skipped events are logged as `not_own_customer` at info level, so count them after the first runs.

### Customer on user deletion (`createCustomerOnUserDeleted`)

**It cancels the user's subscriptions, and this cannot be undone.** The handler expires the open Checkout Sessions of the mapped customer, cancels its subscription schedules and subscriptions at once (no final invoice, no proration, no refund) and then removes the mapping. If something can still bill, it rejects and keeps the mapping; turn retries on for the trigger so that it runs again. With `cancelSubscriptions: false` the subscriptions keep billing and the billing portal can no longer find the customer. What is ended, and what is not, is in [erasing a user](user-erasure.md#what-is-ended-at-stripe).

| Option                | Label                | Description                                                | Validation                                                                       |
| --------------------- | -------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `store`               | Customer store       | The mapping to remove from. Both kit stores can.           | must provide `remove`, and `get` unless `cancelSubscriptions` is false           |
| `stripe`              | Stripe client        | From `createErasureStripeClient(secretKey)`.               | needed unless `cancelSubscriptions` is false; a client that cannot cancel throws |
| `cancelSubscriptions` | Cancel subscriptions | Ends what can still bill the user before the mapping goes. | `true` (default) or `false`                                                      |

### Subscription sync (`createSubscriptionHandlers`)

| Option       | Label               | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Validation                                                           |
| ------------ | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `source`     | Subscription source | From `createStripeSubscriptionSource(secretKey)`.                                                                                                                                                                                                                                                                                                                                                                                                           | not checked when created; a publishable or malformed key throws      |
| `store`      | Subscription store  | Newer state is kept against older.                                                                                                                                                                                                                                                                                                                                                                                                                          | not checked when created                                             |
| `unlinked`   | Unlinked store      | Where a subscription with no user id is kept until its customer is linked (`createFirestoreUnlinkedStore(db)`); pair it with `createUnlinkedAttachHandlers` on `customer.created` and `customer.updated`.                                                                                                                                                                                                                                                   | optional, must provide `put`, `listForCustomer`, `list` and `remove` |
| `afterWrite` | After write         | Called after the store accepted a state, for example the claims hook. When a subscription moves to another user, it also runs for the user it left; if that run fails, the stored subscription keeps that user in `movedFrom`, and each delivery again repeats the hook for the new user and for that user until it succeeds (a custom store without `settleMoved` tries the user it left once). A failure answers 500 and Stripe delivers the event again. | optional                                                             |

### Claims (`createSubscriptionClaims`)

| Option             | Label              | Description                                                                                                                                | Validation                                                                                                              | Default              |
| ------------------ | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- | -------------------- |
| `auth`             | Firebase Auth      | The `Auth` of `firebase-admin`.                                                                                                            | must provide `getUser` and `setCustomUserClaims`                                                                        | none                 |
| `subscriptions`    | Subscription store | The store the sync writes to (`createFirestoreSubscriptionStore(db)`); the claim is worked out from all of the user's subscriptions in it. | must provide `listForUser`                                                                                              | none                 |
| `claimName`        | Claim name         | The one claim this hook owns.                                                                                                              | lower case letter first, then up to 31 lower case letters, digits or `_`; not a name OpenID Connect or Firebase reserve | `subscription`       |
| `activeStatuses`   | Active statuses    | Stripe statuses that count as entitled.                                                                                                    | non-empty list of words of 1 to 30 lower case letters or `_`                                                            | `active`, `trialing` |
| `pausedCollection` | Paused collection  | What a subscription with paused payment collection counts as. Stripe leaves its status as it was, so by default it keeps the claim.        | `entitled` or `not_entitled`                                                                                            | `entitled`           |
| `plans`            | Plans              | Price id to plan name; the claim holds the plan name instead of `true`.                                                                    | price ids as above; names 1 to 40 characters of `A-Za-z0-9_.-`                                                          | none                 |

**Access can start before a bank debit has settled.** With a bank debit such as ACH or SEPA, Stripe says a subscription can become `active` while its first payment is still processing ([ACH Direct Debit subscriptions](https://docs.stripe.com/billing/subscriptions/ach-debit), read 28 Dec 2026). The kit stores `active` and the hook sets the claim, so access starts at once. If the payment fails, the status changes to the one set in your automatic collection settings, the kit stores it and the claim follows. If your app must wait for the money before it unlocks something that cannot be taken back, do not rely on the claim alone: check the payment record as well.

### Entitlements, invoices, payments, sessions, flags, catalogue handlers

Every part below except `createCatalogueHandlers`, and `createSubscriptionHandlers`, also requires `erased`: the erased-user store that your erasure writes to, or `false` if no user is ever erased. Leaving it out throws. See [late events](user-erasure.md#late-events-the-erased-user-marker).

| Part                           | Options                                                             | Validation                                                                                                                                            |
| ------------------------------ | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createEntitlementHandlers`    | `stripe` (`createEntitlementsStripeClient`), `entitlements` (store) | `customers.retrieve` and `entitlements.listActive`; `apply`. Lists at most 200 entitlements per customer, then marks the record `truncated`.          |
| `createInvoiceHandlers`        | `stripe` (`createInvoiceStripeClient`), `invoices` (store)          | `invoices.retrieve`; `revision`, `apply` and, optionally, `removePreview`. `invoice.upcoming` is registered only when the client has `createPreview`. |
| `createPaymentHandlers`        | `stripe` (`createPaymentStripeClient`), `payments` (store)          | `paymentIntents.retrieve`, `checkout.sessions.retrieve`; `revision` and `apply`                                                                       |
| `createSessionHandlers`        | `stripe` (`createSessionStripeClient`), `sessions` (store)          | `checkout.sessions.retrieve`; `revision` and `apply`                                                                                                  |
| `createFlagHandlers`           | `stripe` (`createFlagStripeClient`), `flags` (store)                | `charges`, `disputes` and `paymentIntents` `retrieve`; `revision` and `applyFlags`                                                                    |
| `createCatalogueHandlers`      | `stripe` (`createCatalogueStripeClient`), `catalogue` (store)       | `products.retrieve` and `prices.retrieve`; `productRevision`, `priceRevision`, `applyProduct` and `applyPrice`                                        |
| `createCustomerRecordHandlers` | `stripe` (`createCustomerRecordsStripeClient`), `customers` (store) | `customers.retrieve`; `revision`, `apply`, `markDeleted` and `applyTaxIds`                                                                            |

Every Stripe client factory takes a secret or restricted key of test or live mode, sets the client's `mode` from it and throws for anything else. A subscription or object without a user id, not in the mode of the client, or not the object the event named is skipped with a code and nothing is written. A restricted key needs `Read` or `Write` on each Stripe resource that the functions you use call; the live setup page `docs/live-setup.md` (in the repository, not in the package) lists those calls for each function, and Stripe names a missing permission in its error.

### Catalogue sync (`syncCatalogue`) and backfill (`createBackfill`)

| Option                       | Label            | Description                                                                                                                                                                                                                                                                                                                                                                                          | Validation                                                                           | Default |
| ---------------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------- |
| `pageSize` (sync)            | Page size        | Items per request.                                                                                                                                                                                                                                                                                                                                                                                   | whole number from 1 to 100                                                           | 100     |
| `maxItems` (sync)            | Item limit       | Most products, and most prices, one run reads. Later runs do not get past it: set it above both.                                                                                                                                                                                                                                                                                                     | whole number of at least 1                                                           | 1000    |
| `reconcile` (sync)           | Reconcile        | Also fetch each stored active item that the active listing no longer has, to repair an archive whose event was missed. A delete whose event was missed is not repaired: the item stays active as stored and is counted in `reconciled.gone`, and its id is listed in `reconciled.goneIds`. Needs a store with `listActive` (the Firestore store has it). Skipped when the run stopped at `maxItems`. | boolean                                                                              | `false` |
| `events` (backfill)          | Events API       | From `createStripeEventsApi(secretKey)`.                                                                                                                                                                                                                                                                                                                                                             | not checked when created; a failing list call ends the run with `events_list_failed` | none    |
| `process` (backfill)         | Processor        | Runs one event through the handlers and records it once, for example from `createEventProcessor`.                                                                                                                                                                                                                                                                                                    | not checked when created                                                             | none    |
| `types` (backfill)           | Event types      | The types to recover, normally the keys of the handlers.                                                                                                                                                                                                                                                                                                                                             | at least one (`RangeError`); sent to Stripe in groups of 20                          | none    |
| `undeliveredOnly` (backfill) | Undelivered only | Only events whose delivery failed.                                                                                                                                                                                                                                                                                                                                                                   | boolean                                                                              | `true`  |
| `maxEvents` (backfill)       | Event limit      | Most events one run records. Events recorded before, refused events and failed events do not count.                                                                                                                                                                                                                                                                                                  | whole number of at least 1                                                           | 1000    |
| `maxFailures` (backfill)     | Failure limit    | Failures in a row after which a run stops. A recorded or duplicate event starts the count again.                                                                                                                                                                                                                                                                                                     | whole number of at least 1                                                           | 100     |
| `timeBudgetMs` (backfill)    | Time budget      | Most milliseconds one run may take. It is checked before each request to Stripe and before each event; when it is used up the run stops with `stopped: 'time_limit'` and still returns its counts and `last`. If it runs out while the run is still paging to its oldest event, nothing is handled.                                                                                                  | whole number of at least 1                                                           | none    |
| `pageSize` (backfill)        | Page size        | Events per request.                                                                                                                                                                                                                                                                                                                                                                                  | whole number from 1 to 100                                                           | 100     |
| `since` (backfill)           | Start            | Only events created at or after this time, in seconds. Not before the 30 days Stripe keeps.                                                                                                                                                                                                                                                                                                          | whole number of seconds, 0 or more                                                   |
| `until` (backfill)           | End              | Only events created at or before this time, in seconds.                                                                                                                                                                                                                                                                                                                                              | whole number of seconds, not before `since`                                          |
| `resumeAfter` (backfill)     | Resume point     | The `last` of the run before: the run starts at its second and leaves out the events up to it.                                                                                                                                                                                                                                                                                                       | an event id and a whole number of seconds                                            |

Stripe lists events from the last 30 days, so a backfill reaches no further back. [^stripe-events-list]

The default list holds only events that Stripe counts as undelivered. In a Stripe test account on 22 Dec 2026, an event made while an endpoint was deleted or not subscribed to its type was not in it, and one made while an endpoint was disabled was in it only in some tries. After an endpoint was off, was replaced, or had event types added, set `undeliveredOnly` to `false`: the run then lists every event of the chosen types from the last 30 days and skips those recorded before.

A backfill pages through the whole backlog on each run to find its oldest event, keeping only the last page, then pages back towards the newest with `ending_before` and replays each page as it arrives ([process undelivered events](https://docs.stripe.com/webhooks/process-undelivered-events)). It holds about one page of events for each group of 20 event types, whatever the size of the backlog. A large backlog takes more requests and more time, not more memory: give the function that runs it enough time for your largest backlog ([Firebase quotas and limits](https://firebase.google.com/docs/functions/quotas)). A Stripe error part way through ends the run with `events_list_failed`; events recorded so far stay recorded, and the next run skips them. If the oldest events always fail, a run stops at `maxFailures` each time and does not reach the newer ones: fix the cause, or raise the limit.

## 8. Run it on the local emulators

This runs the webhook function of section 5 on your machine with the installed package, signs a test event and reads the record. Nothing is deployed. The steps up to "What needs a real test-mode key" need no Stripe account and send nothing to Stripe. You need Node.js 22, the Firebase CLI, and Java 25 or later for the Firestore emulator.

**1. The project.** In an empty folder:

```sh
mkdir functions
```

Save as `firebase.json` in the folder:

```json
{
  "functions": { "source": "functions" },
  "firestore": { "rules": "firestore.rules" },
  "emulators": {
    "functions": { "port": 5001 },
    "firestore": { "port": 8080 },
    "singleProjectMode": true
  }
}
```

Save as `functions/package.json`:

```json
{ "type": "module", "main": "index.js", "engines": { "node": "22" } }
```

Install the package from inside `functions/`, with what it needs, then copy the rules. To try a change that is not released, install the package file that `npm pack` makes instead, as "Try a change in your own project" in `CONTRIBUTING.md` (in the repository, not in the package) describes:

```sh
(cd functions && npm install --no-audit --no-fund @dacks_developer/stripe-firestore-sync-kit@next stripe firebase-admin firebase-functions)
cp functions/node_modules/@dacks_developer/stripe-firestore-sync-kit/firestore.rules firestore.rules
```

Copy the sample of section 5 into `functions/index.js`.

**2. The local secrets file.** The Functions emulator reads secret values from `functions/.secret.local`, which overrides the stored secrets. [^firebase-config-env] This writes three made-up values of the right shape:

```sh
printf 'STRIPE_KEY=sk_test_%s\nSTRIPE_WEBHOOK_SECRET=whsec_%s\nERASED_MARK_KEY=%s\n' "$(openssl rand -hex 12)" "$(openssl rand -hex 16)" "$(openssl rand -hex 16)" > functions/.secret.local
```

Keep the file out of version control, above all once it holds a real test key. Never put a live key in it.

**3. Start the emulators.** A project id that starts with `demo-` has no real project behind it. [^firebase-emulator-firestore]

```sh
firebase emulators:start --only functions,firestore --project demo-kit-local
```

**4. Sign and send a test event.** Save as `send-test-event.mjs` in the folder. It signs the body as Stripe describes: an HMAC-SHA-256 of the time, a full stop and the body, with the endpoint secret. [^stripe-webhooks] The emulator serves the function at `http://<host>:<port>/<project>/<region>/<name>`. [^firebase-emulator-functions]

```js
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';

const secrets = readFileSync('functions/.secret.local', 'utf8');
const secret = /^STRIPE_WEBHOOK_SECRET=(.+)$/m.exec(secrets)[1];
const url = process.argv[2] ?? 'http://127.0.0.1:5001/demo-kit-local/us-central1/stripeWebhook';
// A type with no handler in the sample, so nothing is fetched from Stripe.
const body = JSON.stringify({
  id: 'evt_local_1',
  object: 'event',
  type: 'product.created',
  livemode: false,
  data: { object: { id: 'prod_local_1' } },
});
const time = Math.floor(Date.now() / 1000);
const signature = createHmac('sha256', secret).update(`${time}.${body}`).digest('hex');
const answer = await fetch(url, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'stripe-signature': `t=${time},v1=${signature}` },
  body,
});
console.log(answer.status, await answer.text());
```

In a second terminal, in the same folder:

```sh
node send-test-event.mjs
```

The answer is `200 {"received":true,"outcome":"skipped"}`. Run it again: `200 {"received":true,"duplicate":true}`.

**5. Read the record.** Save as `functions/read-record.mjs`:

```js
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('set FIRESTORE_EMULATOR_HOST first');
initializeApp({ projectId: 'demo-kit-local' });
const record = await getFirestore().collection('stripeEvents').doc('evt_local_1').get();
console.log(record.data());
```

The Admin SDK uses the emulator when `FIRESTORE_EMULATOR_HOST` is set. [^firebase-emulator-firestore]

```sh
FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 node functions/read-record.mjs
```

It prints the type, the time received, `expiresAt` and the outcome `skipped`, and no event body. In the run above a `MetadataLookupWarning` was printed first; the record was read all the same.

**What needs a real test-mode key.** Put a test-mode key (`sk_test_`) in `functions/.secret.local` and restart the emulators for any of these. None of them is run by this walkthrough, so treat this part as not verified.

| Part                                                                                  | Why                                                                                                              |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| An event that a handler processes, in this sample the subscription and invoice events | the handler fetches the object from Stripe                                                                       |
| Checkout, the customer portal, the payment sheets                                     | each call goes to Stripe                                                                                         |
| The catalogue sync and the backfill                                                   | they list from Stripe                                                                                            |
| Events forwarded by the Stripe CLI (`stripe listen --forward-to <function url>`)      | the CLI uses your Stripe account; put the signing secret it prints in `STRIPE_WEBHOOK_SECRET` [^stripe-webhooks] |

## 9. Check it

1. The local walkthrough of section 8 answers 200 and the record is there.
2. After a deployment, deliver one test event to the endpoint and read the `stripeEvents` document: it holds the type, the time received, the outcome and `expiresAt`, never the body (a queued record that failed replays also holds `replayFailures` and `replayLastError`, see the operations guide).
3. Check that the time-to-live policy of section 4 is active. The kit's repository has a script for that: `scripts/ttl-policy.mjs` (in the repository, not in the package).

[^stripe-keys]: API keys and test mode (Stripe documentation, read 20 Nov 2026).

[^stripe-sub-webhooks]: Using webhooks with subscriptions (Stripe documentation, read 20 Nov 2026).

[^firebase-config-env]: Configure your environment (Cloud Functions for Firebase documentation, read 20 Nov 2026).

[^stripe-webhooks]: Receive Stripe events in your webhook endpoint (Stripe documentation, read 20 Nov 2026).

[^stripe-events-list]: List all events (Stripe API reference, read 19 Nov 2026).

[^stripe-webhook-create]: Create a webhook endpoint (Stripe API reference, read 20 Nov 2026).

[^stripe-versioning]: Webhook versioning (Stripe documentation, read 20 Nov 2026).

[^firebase-emulator-functions]: Connect your app to the Cloud Functions Emulator (Firebase documentation, read 26 Nov 2026): https://firebase.google.com/docs/emulator-suite/connect_functions

[^firebase-emulator-firestore]: Connect your app to the Cloud Firestore Emulator (Firebase documentation, read 26 Nov 2026): https://firebase.google.com/docs/emulator-suite/connect_firestore

[^firestore-rules]: Get started with Cloud Firestore Security Rules (Firebase documentation, read 20 Nov 2026).

[^firebase-manage-users]: Manage users (Firebase documentation, read 20 Nov 2026).

[^firebase-auth-events]: Firebase Authentication triggers (Cloud Functions for Firebase documentation, read 20 Nov 2026).

[^firebase-function-retries]: Retry asynchronous functions (Cloud Functions for Firebase documentation, read 25 Dec 2026): `retry: true` in the options of a 2nd gen function. The page's example is a Firestore trigger; it does not mention Authentication triggers.

[^firebase-claims]: Control access with custom claims (Firebase documentation, read 20 Nov 2026).

[^stripe-pause-payment]: Pause payment collection (Stripe documentation, read 27 Dec 2026). The page says that the subscription's status remains unchanged, and that the customer retains access to the service during the pause.

[^firebase-task-functions]: Enqueue functions with Cloud Tasks (Cloud Functions for Firebase documentation, read 20 Nov 2026).

[^cloud-tasks-quotas]: Cloud Tasks quotas and limits (Google Cloud documentation, read 20 Nov 2026); the 100KB figure is on the Cloud Tasks REST reference for creating a task.

[^stripe-upgrades-page]: Stripe API upgrades (Stripe documentation, read 13 Dec 2026).

[^stripe-thin-migration]: Migrate from snapshot events to thin events (Stripe documentation, read 13 Dec 2026).
