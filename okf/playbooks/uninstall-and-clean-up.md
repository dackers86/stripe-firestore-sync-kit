---
type: Playbook
title: Uninstall and clean up
description: What to remove from a Firebase project and a Stripe account when the kit is no longer used, and which data stays unless it is deleted by hand.
status: draft
generated: { by: process:documentation, at: "2026-11-20T16:00:00Z" }
stale_after: "2027-02-20T00:00:00Z"
sources:
  - id: firebase-manage-functions
    resource: https://firebase.google.com/docs/functions/manage-functions
    title: Manage functions (Cloud Functions for Firebase documentation)
  - id: firebase-config-env
    resource: https://firebase.google.com/docs/functions/config-env
    title: Configure your environment (Cloud Functions for Firebase documentation)
  - id: firestore-delete-data
    resource: https://firebase.google.com/docs/firestore/manage-data/delete-data
    title: Delete data from Cloud Firestore (Firestore documentation)
  - id: firestore-ttl
    resource: https://firebase.google.com/docs/firestore/ttl
    title: Time to live overview (Firestore documentation)
  - id: firebase-custom-claims
    resource: https://firebase.google.com/docs/auth/admin/custom-claims
    title: Control access with custom claims (Firebase documentation)
  - id: stripe-webhooks
    resource: https://docs.stripe.com/webhooks
    title: Receive Stripe events in your webhook endpoint
  - id: stripe-idempotency
    resource: https://docs.stripe.com/api/idempotent_requests
    title: Idempotent requests (Stripe API reference)
  - id: stripe-webhook-delete
    resource: https://docs.stripe.com/api/webhook_endpoints/delete
    title: Delete a webhook endpoint (Stripe API reference)
  - id: stripe-customer-delete
    resource: https://docs.stripe.com/api/customers/delete
    title: Delete a customer (Stripe API reference)
tags: [operations, firestore, stripe]
---
# Uninstall and clean up

The setup this page undoes is described in `docs/installation-guide.md`, the installation and configuration guide, and for an install as a function kit in `docs/function-kit-setup.md`.

The kit is a package of functions that your own Firebase functions call, and it is not a Firebase extension. It has no uninstall hook. If you installed it as a function kit with the Firebase CLI, step 1a removes its functions. When you use it as a package, removing the package, or the code that imports it, deletes nothing in Firebase or in Stripe. The only deletes the kit makes are the removal of one user's customer mapping when the optional user-deleted handler (`createCustomerOnUserDeleted`) runs, the removal of an unlinked-subscription record when that subscription is attached to a user or Stripe no longer has it, and the removal of a stored upcoming-invoice preview when Stripe has no next invoice for its subscription. When it runs, that handler first cancels the user's subscriptions in Stripe, as the erasure function does, unless `cancelSubscriptions` is false. Neither the handler nor removing the package deletes another document, a Stripe customer or a webhook endpoint, so everything else it wrote stays until you remove it. Do the steps in this order, in the test project and the Stripe test mode account that you used.

## 1. Stop the input

1. **The webhook endpoint in Stripe.** Delete it on the webhook endpoint page of the Dashboard, or with `DELETE /v1/webhook_endpoints/{id}`.[^stripe-webhook-delete] When Stripe attempts a retry and the endpoint has been deleted, it prevents future retries of that event.[^stripe-webhooks]
2. **The functions you deployed with the kit.** For a function-kit install, step 1a removes them instead. The kit does not name them; they are the HTTPS function that wraps `createWebhookFunction`, the callable that calls `createCheckoutSession`, and, if you wired it, the Auth user-created and user-deleted functions that use `createCustomerOnUserCreated`, `createCustomerOnUserDeleted` and the optional erasure function `createUserErasure`, plus any scheduled function that runs `createBackfill` or the catalogue sync. Remove them from your source and run `firebase functions:delete NAME`; a function that is deleted but still in the source is deployed again by the next `firebase deploy`.[^firebase-manage-functions] The pages do not say what happens to the event trigger of a deleted second generation function; check the Eventarc triggers in the Google Cloud console.
1a. **The function kit, if you installed it with the Firebase CLI.** Run `firebase functions:kits:uninstall --instance INSTANCE_ID`. In the test run it removed the instance's functions, their Cloud Run services and the instance's entry in `firebase.json`, and, for the last instance, the kit's local source and config folders. It was tried on firebase-tools 15.37.0 and 15.39.0; other versions are not checked. The secrets stay, so step 3 covers them.
2a. **The task queue, if you used the queued flow.** Deleting the worker function with `firebase functions:delete` leaves its Cloud Tasks queue, still running. Delete it with `gcloud tasks queues delete QUEUE_NAME --location=REGION --project=<project id>`; the queue has the name of the worker function. Delete that queue only, not the queue of a function you keep.

## 2. Remove what the functions used

3. **Secrets.** The Stripe test key and the endpoint signing secret you stored as function secrets: `firebase functions:secrets:destroy SECRET_NAME`, only after no deployed function references them, because functions that use a deleted secret fail silently.[^firebase-config-env] The command destroys one version, the latest unless you name another. When that leaves no enabled version and the Firebase CLI manages the secret, it deletes the secret too. In test runs with firebase-tools 15.37.0 and 15.39.0, however, version 1 of each secret was destroyed and the empty secrets stayed. So look in Secret Manager afterwards, and delete a secret that is still listed in the Google Cloud console or with `gcloud secrets delete SECRET_NAME`. A function-kit instance stores its secrets as `kit-<instance>-` followed by the name the code declares, unless its `.env` file binds another; destroy only those, and leave a secret of the same plain name that other code reads. Roll or expire the Stripe key in the Dashboard too; the Dashboard has no separate delete for a key.
4. **The time-to-live policy.** `gcloud firestore fields ttls update expiresAt --collection-group=stripeEvents --disable-ttl --database='(default)' --project=<project id>`, or delete it in the console's time-to-live table.[^firestore-ttl] The kit writes `expiresAt` as a timestamp on `stripeEvents` and `stripeUnlinkedSubscriptions`; the `expiresAt` number on a Checkout session document is not a timestamp and no policy applies to it. Disabling a policy took about six minutes in a test run. The pages do not say what happens to expired documents while it is off.
5. **The Firestore rules.** If you copied the kit's `firestore.rules` entries (`stripePayments`, `stripeInvoices`, `stripeSubscriptions`, `stripeCustomerRecords`, `stripeEvents`, `stripeCustomers`, `stripeTrials`, `stripeBackfillState`, `stripeUnlinkedSubscriptions`, `stripeErasedUsers`), remove them from your rules file and deploy it. A rules deploy replaces the whole file that is live, so save the live rules first, and make your change to that copy. The kit's catch-all deny stays correct for any collection you keep.
6. **Custom claims.** If you used `createSubscriptionClaims`, every user who has the claim keeps it until it is cleared. The claim is named `subscription` unless you set `claimName`; its value is `true` or a plan name. Clear it by calling `setCustomUserClaims(uid, null)` (or the same call with the other claims you want to keep and without the kit's) for each user.[^firebase-custom-claims] A token that was already issued carries the old claim until it is refreshed.

## 3. Data: kept and deleted

Nothing is deleted by uninstalling, whether you removed the functions by hand or with the function-kit command: in test runs the stored data stayed after both. Every collection below is at the top level of the database, with default names that you may have changed when you created the store; the kit writes no subcollections. Delete a collection in the console, or with `firebase firestore:delete --database=DATABASE_ID PATH`.[^firestore-delete-data]

The collections, their document ids and their fields are also on the data model page (`concepts/data-model.md` in this bundle), which ships in the package.

| Collection (default name) | Document id | Holds | After uninstall |
|---|---|---|---|
| `stripeEvents` | the Stripe event id | type, time received, outcome, skip code, `expiresAt`; never the event body | kept; expired records are deleted only while the time-to-live policy is on |
| `stripeErasedUsers` | an HMAC of the user id under the key you pass in | flag erased or not, time of the last change; no user id | kept; it is what makes the handlers skip a late event of an erased user, so remove it only when you remove the rest |
| `stripeTrials` | a hash of the user id and the price id | user id, price id, whether the trial is claimed, the id of the claim, time of the last change | kept; deleting a record lets that user have that trial again |
| `stripeBackfillState` | `position` (one document) | the mode (`test` or `live`) of the key that wrote it, the id and creation second of the last event the scheduled backfill went through, when the current full pass began, whether it ended, and a count of runs stuck on a failing event; never an event body | kept; deleting it only makes the next scheduled run a full pass; so does a run with a key of the other mode |
| `stripeCustomers` | a hash of the Firebase user id | user id, Stripe customer id, time recorded | kept, except that the user-deleted handler removes the mapping of a deleted user |
| `stripeCustomerRecords` | the Stripe customer id | user id, tax-exempt setting, deleted flag, created time, time observed, and the tax ID list (id, type and verification status of each, with the time it was observed); no email, name, address, phone, tax ID value or verified name | kept |
| `stripeUnlinkedSubscriptions` | the subscription id | customer id, status, price ids, time observed, `expiresAt`, revision; no user id | kept until the subscription is attached to a user; `expiresAt` is a date for an optional time-to-live policy, and without one nothing expires |
| `stripeSubscriptions` | the subscription id | user id, customer id, status, price ids, items with quantities, pause of payment collection, period end, cancel flag, trial end, creation time, time synced, revision | kept |
| `stripePayments` | the payment intent id | status, amount, currency, user id, customer id, created time, time observed, failure code, revision, and the flags `refunded`, `fullyRefunded`, `disputed` and `amountRefunded`, and the dispute status with the time it was observed (`disputeStatus`, `disputeObservedAt`), and `refundRevision` and `disputeRevision` | kept |
| `stripeCheckoutSessions` | the Checkout session id | status (`expired` or `complete`), mode, user id, created and expiry times, time observed, revision | kept |
| `stripeInvoices` | the invoice id, or `upcoming_` plus the subscription id | status, amounts, currency, user id, customer id, subscription id, payment action flag, created time, time observed, revision, and the refund and dispute flags with their times and revisions when set | kept |
| `stripeEntitlements` | the Firebase user id | customer id, the active feature lookup keys, truncated flag, time observed, and a flag once the customer is deleted | kept |
| `stripeProducts`, `stripePrices` | the product or price id | name, description, image urls, active and deleted flags, default price id, created time, time observed (products); product id, active and deleted flags, currency, amount, type, interval and interval count, lookup key, created time, time observed (prices) | kept |
| `stripeCatalogueDisplay` (only if you turned on the client-readable catalogue) | the product id | name, description, image urls, default price id, and each shown price (id, amount, currency, type, interval and interval count) | kept; it is public to clients if you deployed the opt-in rules, so delete the documents by hand when you stop using the feature |

**Removing one user's records, or all of them.** If you wired the optional erasure function (`createUserErasure`, see `docs/user-erasure.md`), calling it for a user first cancels that user's subscriptions in Stripe (unless `cancelSubscriptions` is false; it cannot be undone), then removes that user's records from `stripePayments`, `stripeInvoices`, `stripeCheckoutSessions`, `stripeSubscriptions`, `stripeUnlinkedSubscriptions` of the user's customers, `stripeEntitlements`, `stripeCustomerRecords`, `stripeTrials` and the `stripeCustomers` mapping, and, only if you passed `claims` when you created it, clears the kit's claim on the user (the user's other claims are kept). It is the way to honour a deletion request, and you can call it from your own script for every user before you uninstall, instead of deleting the collections by hand. It never touches `stripeEvents`, the catalogue collections or the display collection, which hold no user id: delete those as shown above. Call it before you remove the code and the rules that it depends on; a run that fails keeps the mapping and can be repeated.

These documents hold identifiers, statuses, amounts and times. They hold no card data, email address or Stripe event body. A document that carries a Firebase user id is personal data under your own rules; deleting it is your decision, and deleting it by hand does nothing in Stripe.

## 4. Data in Stripe

The kit creates customers (with `firebaseUid` in their metadata), Checkout sessions and, through them, subscriptions and payments. They stay in the Stripe account. Deleting a customer is permanent, cancels its active subscriptions immediately, and the deleted customer can still be retrieved through the API.[^stripe-customer-delete] The kit calls it only through the optional erasure function with `deleteStripeCustomer` set to true, which is off by default; it deletes the customers that are proven to belong to the user (the mapped customer, or one whose customer record names the user). A customer that Stripe already deleted counts as deleted, so a repeat run succeeds. Stripe keeps its own records of payments and invoices (see `docs/user-erasure.md`).

If you delete the `stripeCustomers` mapping but keep the Stripe customer, the next checkout or user-created event for that user may create a new customer (see below). The kit reads the mapping first and, when there is none, asks Stripe to create a customer under an idempotency key that is a hash of the user id. Stripe may remove a key once it is at least 24 hours old.[^stripe-idempotency] Within that time a repeated request with the same key returns the original customer, so none is created; once the key has been removed, Stripe creates a new customer. In that case the old customer stays in Stripe with no mapping. Delete the mapping and the customer together, or neither.

## What a deployment leaves behind

A deployment on a test project created more than steps 1 to 6 name:

- A **Cloud Tasks queue** with the name of the worker function, when the queued flow is used. `firebase functions:delete` left it in a test run; delete it as in step 2a.
- **Cloud Run services**, one for each second-generation function. `firebase functions:delete` and the function-kit uninstall both removed them in the test runs.
- **Container images** in the Artifact Registry repository `gcf-artifacts`. In the test runs, no image of the deleted functions was listed after either way of deleting them. In one of those runs the repository size did not fall at once: it still read about 148 MB, with a one-day cleanup policy on. Check the repository after an uninstall, and delete any image left behind in the console (unverified).
- **Source archives.** The zip that each deploy uploaded to the `gcf-v2-uploads` bucket stayed in every test run. Its name is random, not the function name, so find it by its upload time, and delete it only if it is yours. The zip per function in the `gcf-v2-sources` bucket stayed after the uninstall in one run (13 Dec 2026) and was gone in a later one (14 Dec 2026), so look there too. Older deployments may also have `gcf-sources-...` buckets, which the runs did not check.
- **Service identities** for Pub/Sub and Eventarc that the deploy created, which cost nothing.
- No Cloud Scheduler job, because none of the functions deployed was scheduled. If you run the backfill from a scheduled function, its job stays until you delete it.
- A **second time-to-live policy** when a ledger collection with another name is used (the queued flow): `gcloud firestore fields ttls update expiresAt --collection-group=<collection> --disable-ttl --database='(default)' --project=<project id>`. This step was tried on a second policy and removed it (the listing no longer shows the field); the policy on `stripeEvents` was left in place.
- A user-deleted function removes only the mapping (checked): the Stripe customer that the user-created function made stays and is yours to delete.

Not verified: deleting the project, firebase-tools versions other than the ones named on this page, and what happens to the event trigger of a deleted second-generation function. The test runs deployed no event-triggered function, and no Eventarc trigger was listed before or after.

## What was checked

The collection names, document ids and fields were read from the code (`createFirestore*Store` functions, `firestore.rules`, `createSubscriptionClaims`), and a search of the source found three deletes in the stores, the mapping removal in the Firestore customer store, the record removal in the Firestore unlinked-subscription store and the preview removal in the Firestore invoice store, the removal of a display document in the optional client-readable catalogue (`createFirestoreDisplayCatalogue`), and the deletes of the optional erasure function (`createUserErasure`), which removes one named user's records and is documented in `docs/user-erasure.md`. The commands come from the pages in the source list. On 13 Dec 2026 the function-kit path was run on a test project: the kit, installed by name at version 0.0.2 with firebase-tools 15.37.0, in test mode with a placeholder key, so Stripe was not called. Checked there: the install and deploy, a signed test event, the function-kit uninstall (functions, Cloud Run services, instance entry, local source and config), the secret destroy, the source archives and the images. Not run there: the webhook endpoint step (no endpoint existed), the time-to-live policy, the rules, the claims and the data in Stripe. No live Stripe account was used.

On 14 Dec 2026 both paths were run on the same test project with the published version 0.0.2, firebase-tools 15.39.0 and Stripe test mode.

- **Package path:** six functions wired from `./lib` with their own collection names (two webhook endpoints, a worker, checkout, payment sheet and catalogue refresh). Checked there: deleting the two test endpoints through the API, `firebase functions:delete`, the task queue, the secret destroy, disabling two time-to-live policies on collections with other names, removing the claim while another claim stayed, the stored data, the data in Stripe and what was left behind. The queue was deleted with the command in step 2a.
- **Function-kit path:** an instance installed with a placeholder key, so Stripe was not called. Checked there: a signed test event, the function-kit uninstall, the secret destroy, the stored event record and what was left behind.

Not run on that day: the Firestore rules step and deleting the project.

On 17 Dec 2026 two further steps were tried on the same test project, with firebase-tools 15.37.0.

- **Firestore rules:** run. The live rules, which held the kit's entries, were saved, replaced by a deny-all file without those entries (read back to confirm it was live) and then restored byte for byte from the saved copy. Nothing remained.
- **Event trigger of a deleted second-generation function:** cannot be verified yet. Deploying a throwaway Firestore-triggered function stopped because it needs new IAM grants to Google service agents, which were not made. The functions, triggers, task queues, scheduler jobs, secrets and time-to-live policies were the same before and after.

Still not run: deleting the project.

[^stripe-webhooks]: Receive Stripe events in your webhook endpoint (Stripe documentation, automatic retries, read 20 Nov 2026).
[^stripe-idempotency]: Idempotent requests (Stripe API reference, read 20 Nov 2026).
[^firebase-manage-functions]: Manage functions (Cloud Functions for Firebase documentation, read 20 Nov 2026).
[^firebase-config-env]: Configure your environment (Cloud Functions for Firebase documentation, read 20 Nov 2026).
[^firestore-delete-data]: Delete data from Cloud Firestore (Firestore documentation, read 20 Nov 2026).
[^firestore-ttl]: Time to live overview (Firestore documentation, read 20 Nov 2026).
[^stripe-webhook-delete]: Delete a webhook endpoint (Stripe API reference, read 20 Nov 2026).
[^stripe-customer-delete]: Delete a customer (Stripe API reference, read 20 Nov 2026).
[^firebase-custom-claims]: Control access with custom claims (Firebase documentation, read 20 Nov 2026; setting claims to null clears them).
