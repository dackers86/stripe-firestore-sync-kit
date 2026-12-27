# Changelog

Notable changes to this repository, newest first.

## [Unreleased]

### Added

- The features page says that Stripe Connect events are not supported (the kit does not read the `account` field and makes no Connect call), and says not to add the endpoint to the events of connected accounts.
- The operations page has an upgrade and rollback section, with the steps for each version and what a rollback leaves behind, and a section on the gone ids the deleted-users check and the catalogue reconcile report. The live setup page explains settings for separate test and live projects, with the `.env.<project-id>` files and the `--project` flag (#833).
- New page [first payment in test mode](docs/first-payment-test-mode.md) (#832): from a deployed kit to one payment stored in Firestore, with a test card, and why `stripe trigger` events store nothing. The README links to it, and a test checks the page against the source.
- `createDeletedUsersCheck` can now check a large base in parts (#788). The check you create takes `maxMappings` to read at most that many mappings and `startAfter` to continue after the cursor of an earlier run, and the report has a new `next`: the cursor for the next run, or `null` at the end. Without them a run reads every mapping as before. Every guard on ending applies to each run on its own: `no_user_found` and `maxGone` count that run's part only, so run the ending with the same `startAfter` and `maxMappings` as the run you reviewed. `listMappings` of both customer stores takes `startAfter` and gives each mapping a `cursor`; a custom store has to do the same. The operations page has rough sizes.
- `createDeletedUsersCheck` finds customer mappings of users that Firebase Auth no longer has (#764), the users who stay billed after a dropped user-deleted event or a bulk `deleteUsers`. It reads the mappings through the new `listMappings` of both customer stores, asks Auth 100 user ids at a time and reports the gone ones. It only reports by default; to end billing, pass `endBilling` the user ids you reviewed from a report: the check looks them up once more and ends billing and removes the mapping only for those still gone, with the same step as the user-deleted handler. Nothing is ended when no user is found alive or when more than `maxGone` users are gone (#773, #775). An Auth error, a timeout, a partial answer or an invalid user id is reported as unchecked and ends nothing. The operations page and the Auth concept page describe it.

- The subscription record now keeps `requiresAttention` (#693): null, or the reason, the invoice id and the failure time when Stripe reports that an invoice of the subscription cannot be finalized (`collection_details.requires_attention`). The status does not change for it, so a subscription can be `active` while an invoice cannot collect payment; read this field if you provision access from the status. The claims are unchanged. The subscription sync now also fetches the subscription on `invoice.finalization_failed` and `invoice.finalized`, because Stripe's pages name no event for setting or clearing the field; add those two types to your webhook endpoint if you subscribe to a list of types. A record stored before this change has no `requiresAttention` until its next sync.

### Fixed

- The installation guide now has a section on moving existing customers (#820): record each user's customer in the mapping, set `firebaseUid` on the customer, then load the subscriptions of every status through the subscription handler, with a one-off script a test runs. It says never to match a user to a customer by email address alone.
- The operations page now says what happens to a refund or dispute flag when the payment document does not arrive before Stripe stops retrying (#829): on the plain endpoint nothing is recorded and the flag is not set, a backfill after the document exists sets it, and the queued endpoint keeps waiting for the week. Before, the page said only that the event waits for a week.
- The subscription record now keeps `cancelAt` and `canceledAt` (#830). A customer who cancels in the Stripe customer portal, with the portal set to cancel at the period end, leaves `cancelAtPeriodEnd` false, so a subscription that will end looked as if it would renew. Stripe sets `cancel_at` for both ways of cancelling at the period end, so read `cancelAt` to know that a subscription will end. A stored document has the two fields null until its next sync.
- The live setup page now says what to do after a Firestore restore (#811): repeat the erasures made since the backup first, then run the backfill with `undeliveredOnly: false` and `since` set to the backup time, because the default lists only undelivered events and skips the ones the restore rolled back. It also says Stripe lists events of the last 30 days only, so an older gap needs another route. A test holds the page to this.
- The live setup page now says how to move a project from a test key to a live key without leaving users with paid access (#810): disable the test webhook endpoint first, then remove only the kit's claim from every user and keep their other claims, and note that a signed-in user keeps the old claim until the token is refreshed. A test holds the page to this and runs the sample script.
- The pasted checkout, portal and payment sheet samples now pass `erased` (#809), as the erasure page says. Before, a user who was erased and still held a sign-in token could be sent to Checkout or the portal from a sample taken as it was. A test holds these samples to it.
- A dispute for a payment with no stored document now waits for it for a week counted from the charge, as a refund does (#821). It was counted from when the dispute was opened, so a dispute on an older payment was held for longer than a refund on the same payment. The handler reads the dispute's charge to do this, one more read when the dispute names its payment.
- A subscription that moves to another user now keeps the user it left until that user's `afterWrite` run has succeeded (#825). Before, a failed run for the old user was not repeated when Stripe delivered the event again, so the old user could keep a claim for a subscription they no longer had. The stored subscription has a `movedFrom` list while a user waits, and the stores have an optional `settleMoved`; a custom store without it behaves as before.
- The function kit pages named `.env.local` for the deploy settings, a file the Firebase CLI reads only for the emulator, so a deployed function ran with the defaults and `ENFORCE_APP_CHECK` set there had no effect. They now name the instance's `.env` file, and the App Check step has a check that a call without a token is refused (#812).
- The guide and the deployment checklist now say which path a secret name belongs to: the library path names its own secrets (`STRIPE_KEY`), the function kit uses `STRIPE_API_KEY` and `STRIPE_WEBHOOK_SECRET`, and the two are not mixed. The checklist no longer says the kit deploys nothing: `firebase deploy` deploys its functions.
- The function kit update step now gives a command npm accepts: `npm install <package>@next --save` (or the version you want) in place of `npm update <package>@latest`, which npm refuses (#827).
- The webhook samples in the README and the installation guide pass a `log` that writes the kit's entries with the Firebase logger, so a wrong or rolled signing secret leaves a `no_match` line. The function kit page has one table of the settings, with each default checked against the source by a test. The setup page gives the order of the first deploy, which creates the webhook endpoint after the first deploy and sets the signing secret after that. The uninstall playbook, the installation guide and the troubleshooting page are corrected on the `expiresAt` of unlinked subscriptions, the imports of the function kit and the mode of a refused event (#815).
- The troubleshooting page and the portal and Checkout concept pages say that `upstream_error` covers any other fault, and that a Stripe refusal (a 400, 401 or 403 answer) is `upstream_rejected`. The price check comment names `upstream_rejected` for a metered price (#768).
- The guide, the live setup page and the Checkout concept page name `upstream_rejected` where Stripe refuses a request (a missing key permission, a customer without a valid address, a metered price sent to Checkout), and say where to call `assertSupportedPrices`: from a deploy check or a scheduled job, never while a module loads (#768).
- A project can now name `firestore.catalogue-display.rules` through the package, as it can `firestore.rules` (#789). The file was shipped but missing from the package's `exports`, so a lookup by package path was refused. A test now checks that every rules file in the package is listed.
- `npm run check:changelog` now also fails when the release tool has put its section above `## [Unreleased]` while Unreleased still has notes (#786), so the first automated release cannot leave the hand-written notes under the wrong heading. `CONTRIBUTING.md` says to move the notes into the new version before merging the release pull request.
- The installation guide now says the package needs `firebase-admin` 14.7.0 or later (#785). The floor was raised from 14.6.0 to 14.7.0 when that release was adopted, and 14.7.0 is the version the package is tested with, but the guide still named 14.6.0.
- The erasure page now says when the access claim is cleared (#765): only when `claims` is passed to `createUserErasure`. Without it the Auth account keeps the paid claim, and `claimsCleared` is false in the result. The behaviour is unchanged and `claims` stays optional.
- A refund or dispute on a subscription invoice is no longer given up at once when the invoice was finalised well before it was paid (#759). The one-week wait was counted from the PaymentIntent's creation, which for an invoice can be weeks before the payment, so a payment made just now was skipped as `invoice_not_recorded` while its invoice document was not yet written. The week is now counted from the charge's creation (for a dispute, from the dispute's), and a charge that is a week old is skipped as before.
- A subscription that moves to another user no longer leaves the first user's access in place (#755). The subscription sync now runs the `afterWrite` hook for the user the subscription left as well as for the new user, so the claim from `createSubscriptionClaims` is worked out again for both. This needs a store with `storedUser` (both kit stores have it); a custom store without it behaves as before. An erased user is skipped. If the run for the user who was left fails, the answer is 500, but Stripe's second delivery repeats the hook for the new user only, so that run is not repeated.
- The claims hook now reads all of a user's stored subscriptions, up to 10,000, when the user has more than 100 (#756). Before, a user with more than 100 kept the claim after the paid subscription was cancelled, because the hook left the claim unchanged. Only a user with more than 10,000 is still left unchanged and logged as `subscriptions_truncated`. A user with 100 or fewer is read once, as before.
- The secret scan finds npm tokens (`npm_` followed by 36 letters and digits), and a tracked file over 1 MB is now a finding (`file-too-large-to-scan`) and no longer skipped without a word (#779).
- The installation guide no longer says that the kit keeps one copy of `stripe`, `firebase-admin` and `firebase-functions`: the shrinkwrap file in the package makes npm install its own pinned copies, and yarn and pnpm ignore the file. A new section says what that means for each (#783).

- The pages and the option comments say that a project-level Auth does not see the users of an Identity Platform tenant: the deleted-users check reports them as gone, and the claims hook and the claim erasure set or clear nothing for them. A test shows a lookup that also asks the tenant (#774).
- The guide and the concept page now show the user-deleted trigger with `retry: true` and say what a dropped event costs (#763): the Auth user is gone but the mapping and the subscriptions stay, so the user is still billed. The same holds after a fault longer than the retry window and for a bulk delete with `deleteUsers`. The sentence that said none of this affects correctness is now limited to the user-created trigger.

- A real handler error is no longer hidden when another handler of the same event is waiting (#758). `composeHandlers` threw the first error, so a wait that came first made the worker record the event as waiting, and its attempts were not counted for up to a week. It now throws the first error that is not a wait; if every failure is a wait, the event still waits.

- A subscription keeps its stored user when its customer is deleted (#753). Before, a cancellation for a user who was linked only through the customer could not be tied to the user, so the stored record was not updated and the claims hook did not run, and access outlived the subscription. The sync now keeps the stored user id for the same customer, writes the state and runs the hook; an erased user is still skipped. A custom subscription store can provide `storedUser(subscriptionId)`; without it the subscription is skipped with `no_uid` as before.
- A late cancellation for a deleted customer is no longer kept as an unlinked subscription (#754), and a record kept earlier for it is removed.

- Records that are waiting no longer keep newer queued events out of the replay (#757). A waiting record is replayed every hour, so more of them than a run has places for were listed first in every run. The replay now lists the records that are not waiting first, then the waiting ones, the one replayed longest ago first, in both ledgers. The check that holds the give-ups when most records are at the limit no longer counts waiting records as listed records, so a fault that holds records at the limit is still seen when others are waiting.

- `syncCatalogue` has an opt-in `reconcile` option (#735). It fetches by id each stored active product and price that the active listing did not return, so an archive whose event was never received is repaired, and then refreshes the display documents. A delete whose event was never received is not repaired (see below). It needs the new optional `listActive` of the catalogue store (the Firestore store has it) and is skipped when the run stopped at `maxItems`. The result gains `reconciled` when it is on (its shape is described below).
- A stored item that Stripe no longer has is no longer counted as repaired by `reconcile` (#760). Before, a product or price that a missed delete had left active was counted in `reconciled` and stayed active. It is now counted in `reconciled.gone`, apart from the items the check repaired, and it stays as stored for a look; a live-mode object is counted in `refused`. The result has `complete: false` when `listActive` returned as many ids as `maxItems`, or the run stopped at `maxItems`, so the check did not see every stored item. The guide and the concept page say that a missed delete is not repaired.
- `reconcile` lists the ids of the stored items that Stripe no longer has in `reconciled.goneIds`, the products and prices apart, so each one can be looked at (#760). The count in `reconciled.gone` is unchanged.
- A refund or dispute on a subscription invoice no longer loses its flag at once when the invoice is old but was paid just now (#737). The one-week wait for the invoice document is counted from the charge (#759), not from the invoice's creation or the PaymentIntent's creation. After a week with no invoice document the event is still skipped (`invoice_not_recorded`) and no flag is kept.

- A catalogue product or price is no longer left marked as deleted when Stripe has it (#736). An update or create event that Stripe answers with nothing no longer writes a tombstone; only a deletion event does. A deleted record is still never written again, and the sync now counts the active items it finds for such a record in `deletedRecords` instead of counting them as handled.

- A queued refund or dispute for a young payment with no document yet is no longer given up after about 40 hours (#738). A handler can now throw the new `EventWaitError` when the work cannot be done yet: the worker logs `event_waiting`, marks the record (`replayWaitingAt`, set by the new `recordReplayWait` of both ledgers) and the replay puts it back on the queue about once an hour without counting the replay towards `REPLAY_ATTEMPT_LIMIT`. The flag handlers use it while the payment or invoice document is missing; the one-week rule then writes or skips the flag as before. A ledger without `recordReplayWait` counts every replay as before.
- A product that was archived without an event no longer returns to the client-readable catalogue (part of #735). With a display catalogue, a price event and the sync now read the product of the price again before the display document is rebuilt, so the stored product is archived and the document stays removed.

- The Checkout function now tells a request that Stripe refused (a revoked key, a missing permission or a bad request) from an outage, and logs the class and code of the error (#731). It answers the new fixed code `upstream_rejected`, and the function kit maps it to `failed-precondition`; an app with its own table of the codes should add it. Before, every Stripe failure was `upstream_error` and nothing was logged.

- `assertSupportedPrices` now refuses an archived price (`price_inactive`), a price whose product is archived or gone (`product_inactive`, when the client can read products) and a price of the other type than its allowlist entry (`price_type_mismatch`) (#733). Before, such a price passed the start-up check and failed when a customer clicked. An app that switches on the codes of `UnsupportedPriceError` should add the three.

- Queued-event records held at the replay limit are no longer stuck (#725). While a fault holds them, each run replays the oldest three without counting the replay and marks the rest as seen for a day, so held records do not fill every place of a run and newer events are replayed. `findGivenUp` and `requeueGivenUp` now accept records at the limit, so the recovery steps in the operations guide work. A ledger of your own can provide the optional `recordReplayHold(id, at)` to take part.

- Resuming a backfill with `resumeAfter` no longer loses events of the same second as the last one (#726). Only that one event is left out; the other events of the second are looked at again, and the event record answers the ones handled before as duplicates.

- The payment sheet no longer hands out a payment intent that is still processing, and makes no second one beside it (#698). The call answers the new fixed code `payment_pending`; once the payment fails, the same intent is offered again. An app that lists the codes should add it.

- A Checkout call that replaces a session carrying the trial no longer loses the trial when a Stripe call fails (#697). If the old session cannot be expired it gets its trial mark back, so it still gives the trial back when it expires; if the old session was expired and the new one cannot be made, the claim that it carried is released, so the user can still get the trial.

- The Stripe clients that a user waits on (Checkout, the portal, the payment sheet and the subscription sheet) now give each try of a call 10 seconds instead of the Stripe library's 80, and the function kit's two callables state their 60-second time limit (#705). The installation guide describes the limits.

- The deployment checklist says that a live key takes real money, as the other pages do (#695).

- The uninstall section of the operations guide says what an installed function kit leaves behind: its secrets, its source archives and its data, and how to remove each (#711).

- The customer portal page says that the function kit and the checkout example wrap the portal in a callable function, and that an integration test calls Stripe's test API (#699).

- The payment sheet page no longer says that every call creates a new payment intent. A repeat call for the same user, price and amount inside the ten-minute window gets the same intent back (#699).

- The replay no longer gives a record up after five hourly runs (#696). It counted every job it put on the queue as an attempt, so a worker fault of five hours used them all. It now keeps the time of the last replay (`replayLastAt`) and replays a record again only 1, 2, 4, 8 and then 24 hours after the one before (`REPLAY_SPACING_HOURS`), so a fault can last about 39 hours before a record is given up; the operations guide says so. A run in which at least 5 records at the limit are most of those listed gives none up and logs `replay_give_up_held` once. `findGivenUp` on both ledgers lists the given-up records, and `requeueGivenUpEvents` puts them back in the replay in bulk.

- A failed Stripe call in the portal, payment sheet and subscription sheet now logs the class and code of the Stripe error as fixed tokens, as the webhook logs do (#702). A call that Stripe refused itself (a 400, 401 or 403 answer, such as a revoked key or a missing portal configuration) answers the new code `upstream_rejected`, which the portal function maps to `failed-precondition`; a fault that waiting can pass still answers `upstream_error`. An app that lists the codes should add `upstream_rejected`.

- A refund or dispute that arrives a week or more after its payment, before the payment document is written, no longer loses its flag (#694). `createFlagHandlers` takes an optional `payments` store (the function kit passes it): the handler then writes the payment document from the PaymentIntent it fetched and sets the flag, instead of skipping the event. A refund or dispute on a subscription invoice that has no document after a week is now skipped with the fixed code `invoice_not_recorded` instead of failing on every delivery (#703); its flag is not kept, because the invoice handlers write that document.

- A backfill run can now be limited with `since` and `until` and resumed from the `last` event the run before handled (`resumeAfter`), so a busy account no longer pages through 30 days of events in every run (#701). The events client now gives each try of a Stripe call 10 seconds, like the clients of the webhook handlers.

- The checkout and portal example passes the erased-user store to both of its functions, and reads the `ERASED_MARK_KEY` secret for them, so a sign-in token from before an erasure can no longer start a Checkout or portal session (#706).

- Pages that said a live or restricted key is refused now say that the key decides the mode and that a live key takes real money (#695). The wording check also covers the examples.

- The Stripe clients that the webhook handlers use now give each try of a call 10 seconds instead of the Stripe library's 80, and the function kit's webhook function now states its 60-second time limit instead of leaving it to the platform (#684). The installation guide describes the limits.

- A backfill no longer holds the whole backlog in memory (#687). A run still pages through the backlog once to find its oldest event, then pages back towards the newest and replays each page as it arrives, in the same order as before. It holds about one page of events for each group of 20 event types, and a run that reaches `maxEvents` stops asking for further pages. `listed` and the other counts are unchanged. A run now makes about twice as many list requests, and a Stripe error part way through ends it after some events were already recorded; the next run skips them. `EventsApi.list` now also receives `ending_before`: a custom events source must pass it on to Stripe's list call.

- Function kit installs must also add `payment_intent.processing` to their Stripe webhook endpoint (#678). An install made before that event was listed does not receive processing payments until it is added. The events are listed under Events to enable in the installation guide.

- A Firestore error raised inside a handler no longer reruns every handler (#680). The Firestore client runs a transaction function again when its error carries a retryable code such as 14 (unavailable), so the store now ends the transaction with an error that has no code and then rejects with the handler's own error. Each handler runs once per delivery, and Stripe still gets a 500 and sends the event again.

- A queued event whose handler always fails is no longer put back on the queue by every replay run (#681). The replay now counts each event it queues again as `replayAttempts` on the record; one still `queued` after 5 replays is given up by the next run, which logs `replay_given_up` once and puts nothing on the queue, so it no longer holds back newer records. The record stays `queued`. Both ledgers have the new `recordReplayAttempt`, and `REPLAY_ATTEMPT_LIMIT` is exported. A custom ledger without it works as before and never gives a record up for its attempts.

- A refund or dispute event for a payment that is seven days old or more and still has no payment document is now skipped (`payment_not_recorded`) and answered 200, instead of answered 500 on every delivery for up to 30 days (#683). A newer payment still waits for its document, as before.

- The documentation of `createBackfill` no longer says that the default list holds events sent while an endpoint was off (#682). In a Stripe test account an event made while the endpoint was deleted or not subscribed to its type was not listed, and one made while it was disabled was listed only in some tries. The pages now say to run with `undeliveredOnly: false` after an endpoint was off, replaced or given more event types, with the date of the check.

- The documentation of `syncCatalogue` now says that a later run does not get past `maxItems` (#646). To sync a catalogue with more than 1000 active products or prices, set `maxItems` above both numbers. Nothing in how it runs changed.

- The payment sheet no longer answers with a payment that is already paid or canceled (#639). A second call for the same user, price and amount inside ten minutes got the first response back from Stripe. The function now reads the intent again and makes a new one when the old one is finished.

- A one-off order with nothing to pay, such as one with a 100% promotion code, is now recorded (#638). Stripe makes no PaymentIntent for it, so the event was skipped. `createPaymentHandlers` now fetches the Checkout Session and writes a `succeeded` record with amount 0 to `stripePayments` under the session id (`cs_...`). If you use a restricted key, add Read for Checkout Sessions to the payments client. Orders completed before this change are not filled in.

- Checkout with `taxIdCollection` or `automaticTax` no longer fails for a customer without an address, such as one the kit created (#627, #628). The session now sends `customer_update` with `address` set to `auto`, and with `name` set to `auto` for tax ID collection, so Checkout can replace the address and name already stored on the customer in Stripe. For automatic tax, `keepCustomerAddress` keeps the stored address (#647).

- The function kit pages now name the secrets as the Firebase CLI stores them for an instance, `kit-<instance>-` and then the name in the code (#563). Before, they told you to set and destroy the plain names, which an instance does not read and which other code in the project may use. They also show how to give an instance names of your own. No code changed, and a deployed instance needs nothing.

- A backfill backlog larger than `maxEvents` no longer stops at the same newest batch on every run (#629). A run now lists the whole 30 day backlog and records up to `maxEvents` events, oldest first; `listed` can therefore be larger than `maxEvents`.

- A backfill now stops after 100 failures in a row, with `stopped: 'max_failures'` (#649). Before, a run during an outage sent the whole backlog through the processor. Set the new `maxFailures` option to change the limit. If your code checks every value of `stopped`, add the new one.

- A user whose customer was deleted in the Stripe Dashboard can buy again (#640). The checkout function confirms the deletion with `customers.retrieve`, makes a new customer and records it in place of the old one. A custom store needs the new optional `replace` method for this. The payment sheet, subscription sheet and portal functions do not replace a deleted customer yet.

- The payment sheet refuses a price with `transform_quantity`, such as a price per pack, with `price_not_supported` (#641). It multiplied the unit amount by the quantity, which could charge more than the price says. Sell such a price with Checkout. If you pass your own Stripe client to the payment sheet, include `transform_quantity` in the price it returns, or the check cannot run.

- The payment sheet and subscription sheet functions replace a stored customer that Stripe reports as deleted, and the portal function answers `no_customer` for one (#658). Before, all three answered `upstream_error`. A restricted key for the portal now also needs to read customers.

- A trial started by the subscription sheet is now canceled by Stripe when it ends with no payment method (#642). Before, a user who closed the sheet was invoiced at the end of the trial and the subscription became `past_due`. The trial still starts when the sheet opens. Subscriptions created earlier are not changed. If you pass your own Stripe client, pass `trial_settings` on.

- A product id of your own, such as one with a hyphen, now works in the catalogue (#643). Before, its events were skipped and `syncCatalogue` threw. A price without a `price_` id, such as an old plan, is skipped: its events with `unsupported_id`, and `syncCatalogue` counts it in `refused`. An old plan an earlier sync wrote is not removed from the private collection, but is left out of the display catalogue.

- Archived prices no longer push current ones out of the client-readable catalogue (#644). The price query read 100 prices of any state, so a product with many archived prices could lose active prices or its whole display document. It now reads active prices only.

- A payment that is still processing is now recorded (#645). The payment handlers take `payment_intent.processing`, so add that event type to your Stripe webhook endpoint.

### Added

- The catalogue keeps the amounts of a price's currency options (#654) as `currencyOptions` in `stripePrices`. Run a sync to fill it in for prices synced before.
- A `customerMetadata` option adds server-set metadata to the customers the kit creates.
- Checkout can make an invoice for a one-off payment (#651): set `options[priceId].invoiceCreation`.

- A Checkout trial can start without a card (#655): set `options[priceId].trialWithoutCard` to `cancel` or `pause` for what happens at its end.
- A server-chosen discount per price for Checkout (#650): set `options[priceId].discount` to a coupon or a promotion code id. It is never taken from the request.
- Embedded Checkout (#652): `createEmbeddedCheckoutSession` answers the client secret for Checkout's embedded form.

- A checkout price option, `keepCustomerAddress`, for a price with `automaticTax`: the stored address of the customer is not replaced, and tax is calculated from it. A customer without a valid address cannot start a checkout for such a price (#647).

- `createQueuedEventReplay` puts back on the queue the events whose record stayed `queued` after the task queue used up its retries (#501). It fetches each event from Stripe again by id, so `createStripeEventsApi` gains `events.retrieve`, and the key needs Events read. Run it on a schedule; the installation guide has a sample.
- The buyer can change the quantity in Checkout (#653): set `options[priceId].adjustableQuantity`, for example to sell seats.

### Changed

- The pinned Stripe API version is now `2026-12-16.endive`, and the package requires `stripe` 23.4.0 or later below 24. A webhook endpoint created for `2026-11-18.endive` keeps working: its events are still processed and the version difference is logged. To stop the log line, create an endpoint for the new version.

- The package now requires `firebase-functions` 7.4.1 or later, as a dependency and as a peer. A codebase on 7.4.0 needs to update it.

- The function kit webhook makes its Stripe clients once per function instance and reuses them for later requests, instead of making five new ones on every request (#601). A changed API key makes a new set. Nothing changes in what the webhook answers or writes.
- `npm run audit` now also fails on an advisory of any severity in a package that the published `npm-shrinkwrap.json` installs (#585). A finding in a development tool below high severity still passes.
- The published `package.json` no longer lists this repository's development scripts, which ran files that the package does not ship (#562). Nothing changes for an installed project, and the repository keeps every script.
- A handler that finds its record changed since its fetch now waits a random, growing time (up to 200 ms) before it fetches again, up to the same five tries, so that many events for one record do not all write it again at the same moment. After the fifth conflict the delivery still fails and Stripe sends it again.
- Entitlements are ordered by revision instead of the clock of each function instance (#484): a list is written only when the record still has the revision read before the list was fetched, else the handler fetches again. A custom entitlement store must now provide `revision(uid)`, and its `apply(uid, state, expected)` takes that revision and answers `conflict` when the record changed meanwhile. Stored documents need no migration; deploy all functions that write entitlements together.

- The product and price catalogue is ordered by revision instead of the clock of each function instance (#484), a stored-shape change: each catalogue document gains an optional `revision` field, and a document without one still reads and is written as before. A product or price is written only when the record still has the revision read before it was fetched, else the handler fetches again, up to five times, and then the delivery fails and is sent again. **Breaking for a custom catalogue store:** it must provide `productRevision(id)` and `priceRevision(id)`, and its `applyProduct(id, state, expected)` and `applyPrice(id, state, expected)` take that revision and answer `conflict` when the record changed meanwhile. `syncCatalogue` now fetches each listed item by its id and writes it the same way, so its `stripe` client needs `retrieve` as well as `list` (`createCatalogueStripeClient` has both). Stored documents need no migration; deploy all functions that write the catalogue together.

- Customer records and their tax ID list are ordered by one revision instead of the clock of each function instance (#484), a stored-shape change: each customer record document gains an optional `revision` field, and a document without one still reads and is written as before. A customer or tax ID event writes only when the record still has the revision read before its fetch, else the handler fetches again, up to five times, and then the delivery fails and is sent again. A write that would change nothing is not made. A deletion needs no revision and a deleted customer is never brought back. **Breaking for a custom customer record store:** it must provide `revision(customerId)`, and `apply(customerId, state, expected, taxIds?)` and `applyTaxIds(customerId, state, expected)` take that revision and answer `conflict` when the record changed meanwhile; `markDeleted(customerId, observedAt)` no longer answers `stale`. Stored documents need no migration; deploy all functions that write customer records together.

### Fixed

- The kit's webhook no longer answers 500 `misconfigured` to every delivery because of a setting that only checkout or the portal uses, such as a wrong return page (#597). It now reads and checks only the API key, the signing secret, the erasure key and the retention days.
- The queued-event replay no longer lets records it cannot replay hold back newer ones (#567). The Firestore ledger now lists queued records oldest first across all of them, not only the first 1000 in document id order, and a record whose event Stripe no longer has, or returns with another id or type, on 5 replays is left out of the listing and stays `queued`; a failed fetch or enqueue is never counted. Such a record keeps `replayFailures` and `replayLastError` (an error class or a fixed code); both fields are optional and old records need no migration. A custom ledger can provide `recordReplayFailure(id, lastError)` for the same behaviour; without it a record is never given up. The operations guide says how to find and clear records at the limit.

## [0.0.2]

### Fixed

- The kit's callable functions answered `INTERNAL` to every signed-in user when installed (#566): firebase-functions starts an app of its own to check the caller's ID token, and the kit then took that for its own app and never started the default one, so Firestore found no default app. The kit now starts the default app whenever it is missing.
- A stored upcoming-invoice preview is removed when Stripe has no next invoice for its subscription (#500). The removal follows the revision rule of the invoice writes, so a preview written after its fetch began stays. A custom invoice store can provide `removePreview(id, expected)`; without it the preview stays as before.

## [0.0.1]

### Added

- The first release. Feedback is welcome through issues, and pull requests are open. Not maintained by, affiliated with or endorsed by Stripe or Google.
- A webhook handler that verifies Stripe's signature on the raw body, records each event once and answers with fixed codes. An optional queued flow records an event, puts a job on a queue the app provides and answers at once; a worker runs the handler.
- Handlers and Firestore stores for payments, Checkout sessions, refund and dispute flags, subscriptions, invoices, customer records and tax ID statuses, the product and price catalogue and entitlements, with an optional custom claim for active or trialing subscriptions and optional storage of subscriptions that have no user yet.
- Functions for a signed-in user: hosted Checkout (allowlisted prices and return pages, per-price options, tax rates, quantities and trials), the billing portal, and a payment sheet and a subscription sheet for mobile apps.
- Optional Auth user-created and user-deleted handlers, an erasure of a user's payment records that cancels their subscriptions by default (this cannot be undone), and an erased-user store that keeps later events from writing those records again.
- Stripe test and live keys, secret and restricted. The mode is read from the key, and events and objects of the other mode are refused or skipped.
- A function kit (`function-kit/`) with `stripeWebhook`, `createCheckoutSession` and `createPortalSession`, optional App Check on the two callable functions and a cap on their instances. `npm run kit:bundle` writes a folder that installs without either of the kit's packages being on a registry; their dependencies come from the npm registry.
- Firestore rules, a backfill for events from the last 30 days, a refresh of the client-readable catalogue, a setup check (`npm run doctor`) and installation, operations and security documentation.
- Tests that run offline and on the Firestore emulator, optional integration tests against the Stripe test API with a clean-up of the run, and checks of the package contents, licences, secrets and documentation links.

### Changed

- The function kit no longer reads `FUNCTIONS_REGION` (#530). Its functions take their region from the global options of the kit's source folder. A kit installed by name gets the `FUNCTION_DEFAULT_REGION` setting there. A folder written by `npm run kit:bundle` uses the Firebase CLI's default region, `us-central1`, unless an `index.ts` in it calls `setGlobalOptions({ region })` (see the function kit readme). A `FUNCTIONS_REGION` line in `.env` can be deleted.

### Known limits

- Use a separate Firebase project for test and for live.
- Refunds and disputes are recorded and change no access: the app decides.
- Customer records, entitlements and the catalogue are still ordered by the clock of each function instance: when clocks differ by more than the time between two fetches, the later state is skipped and the older one stays stored until another event is handled with a later time.
- In the queued flow, when a job runs out of attempts, or the queue loses it, its record stays `queued` although Stripe was answered: the event has to be sent again, and nothing sweeps it.
- When Stripe has no next invoice for a subscription, a preview stored earlier under `upcoming_<subscription id>` is not removed: read it together with the status of the subscription.
- The functions do no rate limiting. The kit creates no time-to-live policy, and never deploys rules.
