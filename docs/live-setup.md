# What a live setup needs

What to settle before the kit runs with live keys, besides the [deployment checklist](deployment-checklist.md). The kit is developed and tested in Stripe test mode only. Stripe and Firebase pages were read on 26 Nov 2026.

## Separate projects

Use one Firebase project for test and another for live, each with its own Stripe key and its own webhook signing secrets. Stored records do not say which mode they came from, so one project must never receive both.

The kit does not enforce this. It refuses events and objects whose mode differs from the key it was given, and nothing more.

## Settings for test and live projects

Each project has its own settings and secrets. The kit reads its text settings from the instance's `.env` file, which for the function kit is `function-kits/stripe/config-stripe/.env` (see [the settings of the function kit](function-kit.md#settings)). Firebase also reads a file named for the project id, `.env.<project-id>`, in the same folder, so one folder can hold both sets:

- `.env` for the settings every project shares, or none at all;
- `.env.<test-project-id>` with the test price ids, page addresses and portal configuration of the test project;
- `.env.<live-project-id>` with the live price ids, page addresses and portal configuration of the live project.

Deploy to one project at a time, and name it on the command, so that the right file is read and the right project receives the functions:

```sh
firebase deploy --only functions:stripe --project <test-project-id>
firebase deploy --only functions:stripe --project <live-project-id>
```

The Stripe key and the webhook signing secret are not in these files. Set the test key only in the test project and the live key only in the live project, each as a function secret. `.env.local` is read by the emulator only; deploy does not read it, so do not keep a project's settings there.

## Moving a project from a test key to a live key

The stored mapping from a user to a Stripe customer does not say which mode its customer was made in. A test customer id is not found by a live key, so after a key is swapped inside one project, Checkout, both sheets and the portal answer `upstream_error` for every user who already has a mapping. Use a new Firebase project for live ([Separate projects](#separate-projects)). If you must keep one project:

1. Stop the checkout, sheet and portal functions, or take the app's purchase buttons away, so that nothing writes while you work.
2. Disable the test-mode webhook endpoint in the Stripe Dashboard (test mode, Developers, Webhooks), before you delete anything. While it is enabled, a test event still reaches your function and writes records and claims again.
3. Export what you want to keep, then delete the test-mode records the kit wrote: every collection in the list under [Uninstall and clean up](operations.md#uninstall-and-clean-up), but keep `stripeErasedUsers`, so that an erased user stays erased. Users keep their Firebase accounts; each user gets a live customer at their first checkout.
4. Remove the kit's paid claim from every user. The collections do not hold it: the claim lives in the user's Firebase Auth record, and a user who got it in test mode would keep paid access in live mode without having paid. Remove only the claim the kit sets (`claimName` of `createSubscriptionClaims`, `subscription` by default) and keep every other claim, because setting custom claims replaces the whole set ([custom claims](https://firebase.google.com/docs/auth/admin/custom-claims), read 27 Dec 2026). With the Admin SDK, in a script you run once:

   ```js
   import { initializeApp } from 'firebase-admin/app';
   import { getAuth } from 'firebase-admin/auth';

   initializeApp();
   const auth = getAuth();
   const CLAIM = 'subscription'; // your claimName
   let pageToken;
   do {
     const page = await auth.listUsers(1000, pageToken);
     for (const user of page.users) {
       const { [CLAIM]: removed, ...rest } = user.customClaims ?? {};
       if (removed === undefined) continue;
       await auth.setCustomUserClaims(user.uid, Object.keys(rest).length === 0 ? null : rest);
     }
     pageToken = page.pageToken;
   } while (pageToken);
   ```

   A user who is signed in keeps the old claim in their ID token until the token is refreshed, which happens within an hour, or at once when the app calls `getIdToken(true)` or the user signs in again. Rules and functions that read the claim from the token see the old value until then. See [what to gate on](installation-guide.md#what-to-gate-on).

5. Replace the key and the webhook signing secrets with the live ones, and add the live webhook endpoint.
6. Deploy, then try one purchase with a card you own.

A user who paid in test mode has nothing to carry over: the records of a test payment are not a live payment, and the kit does not move them.

## Restricted key permissions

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

## Rotate keys and signing secrets

An API key ([Stripe API keys](https://docs.stripe.com/keys)):

1. Rotate the key in the Dashboard and choose when the old one expires. Both keys work during that time, for up to 7 days; choosing now deletes the old key at once.
2. Set the new value: `firebase functions:secrets:set <name>`. For a function kit, see [change a value](function-kit-setup.md#change-a-value).
3. Deploy again every function that lists the secret; a function picks the new value up only then ([configure your environment](https://firebase.google.com/docs/functions/config-env)).
4. Check that events are processed and a function call works, then let the old key expire and destroy the old secret version (`firebase functions:secrets:destroy <name>@<version>`). A function that uses a destroyed value fails without a message.

A webhook signing secret ([webhooks](https://docs.stripe.com/webhooks)):

1. Roll the secret of the endpoint and delay the expiry of the old one (up to 7 days). Stripe signs with both during that time, and the kit accepts a request when any signature matches the one secret it holds.
2. Set the new value and deploy as above before the old secret expires. After that, a function still holding the old one answers `no_match`.

Each endpoint has its own secret; the inline and the queued endpoint do not share one.

The kit does not rotate anything, hold two secrets, or notice that a key is about to expire. A rotation of a key or a secret with the kit has not been tried.

## Watch for failed and queued events

Watch the function logs ([logs](https://firebase.google.com/docs/functions/writing-and-viewing-logs) describes logs-based metrics and alerts on them) for:

- `processing_failed`: a handler or the store failed. `misconfigured`: a secret is missing or malformed. `no_match` more than once: a wrong or rolled signing secret.
- `enqueue_failed` and `invalid_job` in the queued flow.
- `live_event_refused`, `test_event_refused` or `mode_mismatch`: an endpoint, key or client of the wrong mode.
- Records in `stripeEvents` whose `outcome` stays `queued`, and `replay_unavailable`, `replay_refused`, `replay_failed`, `replay_given_up` or `replay_give_up_held` from a scheduled `createQueuedEventReplay`, and records with a `replayFailures` of 5, which the replay no longer tries.

Stripe shows each delivery as delivered, pending or failed in the Dashboard ([manage webhook endpoints](https://docs.stripe.com/events/manage-webhook-endpoints)). The meaning of each code is in [troubleshooting.md](troubleshooting.md).

The function kit writes each entry at the severity of its code, so a filter on severity finds them without one filter per code: `processing_failed`, `misconfigured`, `enqueue_failed`, `replay_failed`, `replay_given_up`, `upstream_error` and `upstream_rejected` are errors; refusals such as `no_match`, `live_event_refused`, `api_version_mismatch` and `mode_mismatch` are warnings (anyone can send a request to the public endpoint, so a refusal never counts as an error), as are `unknown_setting_value` (a setting the kit does not know) and a `backfill` summary with `failed` above zero; everything else, including `applied` and the normal answers to a request, stays at info. An example filter for the logs explorer:

```
resource.type="cloud_run_revision"
severity>=ERROR
```

and, for the refusals, the same filter with `severity=WARNING`. A queued or other function that you write yourself with the library logs what you pass to its `log` option, at the severity you choose.

The kit does not send alerts or keep metrics, and it replays records that stay queued only when you schedule `createQueuedEventReplay`.

## Replay events

- Stripe retries a failed delivery for up to three days in live mode, and three times over a few hours in a sandbox ([webhooks](https://docs.stripe.com/webhooks)).
- You can resend one event from the Dashboard for up to 15 days, or with `stripe events resend <event_id> --webhook-endpoint=<endpoint_id>` for up to 30 days ([webhooks](https://docs.stripe.com/webhooks)).
- `createBackfill` lists undelivered events of the last 30 days and runs them through the processor; see "Recover missed events" in [operations.md](operations.md).
- A record that stays `queued`: a scheduled `createQueuedEventReplay` fetches the event again and puts the job back on the queue; for an event older than Stripe keeps, resend it to the queued endpoint while Stripe allows it. The backfill's processor leaves an event that already has a record alone.

An event recorded as `skipped`, for example for a missing user id, is not run again by a resend or a backfill: it is a duplicate. The kit does not offer a way to run a recorded event again. For a handler added after its events arrived, see "A handler added later" in [operations.md](operations.md).

## Expiry and backups

- Create the time-to-live policy for `expiresAt` on each event collection you use; see section 4 of the [deployment checklist](deployment-checklist.md). It removes event records only.
- Firestore can take daily and weekly backups, kept for up to 14 weeks, and a restore writes to a new database; a backup does not include time-to-live policies, so create them again ([backups](https://firebase.google.com/docs/firestore/backups)). Point-in-time recovery reaches back up to 7 days ([point-in-time recovery](https://firebase.google.com/docs/firestore/pitr)).
- After a restore, records are as old as the copy. Bring them up to date in this order:
  1. **Repeat the erasures first.** A user erased after the backup comes back with their records, and the restored copy has no erased mark for them, so a backfill would write their records again. The kit keeps no list of erased ids, by design: take the ids from your own deletion log, run `createUserErasure` again for each, and only then continue.
  2. **Then run the backfill with `undeliveredOnly: false` and `since` set to the time of the backup** (seconds since the epoch). The default lists only events that Stripe counts as undelivered; the events the restore rolled back were delivered, so the default skips exactly the ones you need. With `undeliveredOnly: false` every event of your types since `since` is listed, an event the copy already holds is skipped as a duplicate, and the others are handled. See "Recover missed events" in [operations.md](operations.md).
  3. **Know the limit.** Stripe lists events of the last 30 days only ([list events](https://docs.stripe.com/api/events/list)), and the backfill never reaches further back. When the backup is older than 30 days, the gap before that is not recovered by an event: read the objects again from Stripe with your own script, or restore a newer copy.

The kit does not back anything up or restore it, and a restore of its records has not been tried.

## Rate limiting

The functions that a user can call (Checkout, the portal, the payment sheets) create things in Stripe each time they are asked. Limit them per user in the function that calls them. App Check rejects requests to callable functions without a valid attestation once enforced ([App Check](https://firebase.google.com/docs/app-check)); it is not a limit per user. A maximum number of instances caps load, and requests beyond it can be refused with 429 ([manage functions](https://firebase.google.com/docs/functions/manage-functions)), so set it with care on the webhook.

The kit does not limit any rate. The function kit can require App Check and caps the instances of its callable functions ([setup guide](function-kit-setup.md#app-check-and-the-cap-on-instances)).
