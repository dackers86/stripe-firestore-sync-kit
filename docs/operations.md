# Operations

Security rules, recovering missed events, watching upstream changes and removing the kit.

## Security rules

The kit accepts Stripe test and live keys, secret and restricted, and reads the mode from each key. Card numbers must never reach this code, its logs or its storage. Development and the repository's tests use Stripe test mode and the Firebase emulators only. An event or session is used only when its mode matches the key's.

`firestore.rules` ships with the package: a signed-in client may read its own payment, invoice, subscription and customer record documents, and no client may write anything. The kit writes from the server, which bypasses the rules. To deploy, reference the file from `firebase.json` with `"firestore": { "rules": "firestore.rules" }` and run `firebase deploy --only firestore`. A list query must filter on the owner field. The rules use the default collection names. They are checked on the Firestore emulator by `npm run test:emulator` and are not tested against a deployed project. See `okf/concepts/security-rules.md` (in the repository, not in the package).

## Recover missed events

A missed event stays missed unless something fetches it. `createBackfill` lists undelivered events from the last 30 days through the Events API, in pages, and runs each through the same processor the webhook uses, so an event that was recorded before is skipped and a second run changes nothing:

```ts
const process = createEventProcessor({ endpointSecret, store, handlers });
const run = createBackfill({
  events: createStripeEventsApi(secretKey), // the key whose mode the handlers use
  process,
  types: Object.keys(handlers),
});
const result = await run(); // counts: listed, applied, skipped, duplicates, refused, failed
```

A run can be limited to a window with `since` and `until` (seconds since the epoch), and it returns `last`, the last event it handled before its first failure. Pass that as `resumeAfter` to the next run: the next run starts at that event's second, leaves out that one event, and does not page again through the days before it. The other events of that second are looked at again, because Stripe gives no order inside a second; the event record answers the ones handled before as duplicates, which do not count towards `maxEvents`. This matters on a busy account with `undeliveredOnly: false`, where every run otherwise pages through the whole 30 days to find its oldest event and can reach the function time limit before it gets to the recent end; give each run a window, or resume from `last`.

Run it on demand or from a scheduled function. The function kit has one, off by default: set `ENABLE_SCHEDULED_BACKFILL=on` in the instance's `.env` file and deploy again, and it runs every six hours and logs how many events it listed, applied, found already recorded and failed (see [the setup guide](function-kit-setup.md) for what it costs and how it keeps its place between runs). Events older than 30 days cannot be listed. By default the run lists only events that Stripe still counts as undelivered, which does not reliably include an event made while an endpoint was disabled, deleted or not subscribed to its type. After an endpoint was off, was replaced, or had event types added, run it with `undeliveredOnly: false`: it lists every event of those types from the last 30 days, and an event recorded before is skipped. Checked on 22 Dec 2026 in a Stripe test account, with one new customer event per try: with the endpoint deleted, or not subscribed to the event type, the event was not listed (one try each); with the endpoint disabled it was listed in two of six tries; with an enabled endpoint that did not answer it was listed. Live mode was not checked. The listing itself is tested with a fake Events API and on the Firestore emulator, not against a real Stripe sandbox. See `okf/concepts/backfill.md` (in the repository, not in the package).

**A handler added later.** An event with no handler when it arrives is recorded as `skipped`, and a recorded event is a duplicate for every later run. So after a handler is added for a type that has already arrived, a backfill with the same store does not run it. To run the new handler over the last 30 days, create a processor with `createEventProcessor` whose handlers hold only the new types, and whose store is `createFirestoreEventStore` with `collection` set to a second event collection. Then run `createBackfill` with `types` set to the new types and `undeliveredOnly: false`, because those events were delivered and the default lists only the undelivered ones. The second collection holds only the new handlers' records and leaves the first one alone, so give it its own time-to-live policy, as for the first one (the time-to-live step of the deployment checklist). The repository's test for this case, test/backfill-added-handler.test.ts (in the repository, not in the package), runs it against a fake Events API and an in-memory store.

## Set claims for existing subscribers

The claims hook runs only when a subscription is written. When it is added to a project that already has subscribers, or when `claimName`, `plans`, `activeStatuses` or `pausedCollection` is changed, each user keeps the old claim (or none) until the next event of one of their subscriptions. `createUserClaimsRefresh` works out the claim for one user id from the user's stored subscriptions and sets it, with the steps of the hook and no subscription write. Run it once for each user after the change.

**Load the subscriptions first.** The function reads only the subscriptions in the store. Before the loop, load all existing subscriptions into the store (see [moving existing customers](installation-guide.md#moving-existing-customers) in the installation guide). Then try the function on a few known subscribers and look at their claims. Only then run the loop. A user with nothing stored loses the claim, and that includes a value the app set itself under `claimName`.

```js
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import {
  createSubscriptionClaims,
  createUserClaimsRefresh,
} from '@dacks_developer/stripe-firestore-sync-kit/lib';

initializeApp();

const config = {
  auth: getAuth(),
  subscriptions: subscriptionStore,
  plans,
  pausedCollection: 'not_entitled',
};
const hook = createSubscriptionClaims(config); // passed to createSubscriptionHandlers as afterWrite
const refresh = createUserClaimsRefresh({ ...config, oldClaimName: 'premium' }); // oldClaimName is optional

const counts = {};
let pageToken;
do {
  const page = await getAuth().listUsers(1000, pageToken);
  for (const user of page.users) {
    try {
      const { outcome } = await refresh(user.uid);
      counts[outcome] = (counts[outcome] ?? 0) + 1;
    } catch {
      counts.failed = (counts.failed ?? 0) + 1;
    }
  }
  pageToken = page.pageToken;
} while (pageToken);
console.log(counts); // written, unchanged, user_not_found, claims_too_large, subscriptions_truncated, failed
```

- **Use the same configuration as the hook.** Build one object for both, as above. A refresh with another `plans`, `activeStatuses` or `pausedCollection` sets a claim that the hook then changes at the next event of the user.
- **Other claims are kept.** The claims are read, only the claim the kit owns (and `oldClaimName`) is changed, and all are written back. The read and the write are not one transaction, so a write by another process between them can drop a claim (see `okf/concepts/claims-and-entitlements.md` (in the repository, not in the package)). Nothing is written when the claims already match, so the loop can be run again.
- **An old claim name is removed in the same write.** `oldClaimName` is checked like `claimName`: it must be a usable claim name, it may not be a name that OpenID Connect or Firebase reserve, and it may not be the current `claimName`. The result says `removedOldClaim` when it was there. The old claim counted towards the limit of 1000 bytes of claims, so removing it makes room.
- **The result says what happened.** `written`, `unchanged`, `user_not_found` (Auth does not have the user; with an Identity Platform tenant, use the Auth of the tenant), `claims_too_large` (nothing is written when a claim to add or change would put the result over 1000 bytes, so the old plan name stays; the result then has `overByBytes`, the least to remove from the user's other claims, and a change to a longer plan name needs more room than one to a shorter name; a write that only removes the claim is never refused for size) and `subscriptions_truncated` (a user with more than 10,000 stored subscriptions is left unchanged).
- **A failed read or write throws.** Nothing is changed by a failed read. Count the failures, as above, and run the loop again for the rest: a run is safe to repeat.
- **A user with no stored subscription** gets no claim. Any value under `claimName` is removed, whoever set it.
- **Do not write the user ids to a log.** Keep the counts only. Listing users is [Firebase Admin SDK](https://firebase.google.com/docs/auth/admin/manage-users#list_all_users) work that this function does not do for you.

## Tag existing customers

For an app that turns `customerMetadata` on after it already has customers, `scripts/tag-customers.mjs` (in the repository, not in the package) adds the missing entries to the customers in the kit's customer mapping. It is run by hand from a clone of this repository (`npm ci`, then `npm run build`).

It walks the mapping, never Stripe's customer list, so a customer the kit never mapped is not reached. It sends only the keys a customer lacks. A key that is there with another value is left as it is and counted as `differing value`, for you to decide. It prints counts only.

1. Make a [restricted key](https://docs.stripe.com/keys) for this job: Customers **Read** for the dry run, Customers **Write** for the write run, nothing else. Delete it afterwards.
2. Sign in so that the script can read your project's Firestore (application default credentials), and put the key in the `STRIPE_API_KEY` environment variable. It is never passed as an argument.
3. Run the dry run, which only reads: `node scripts/tag-customers.mjs --project <project id> --metadata '{"app":"mine"}'`
4. Read the counts, then run the same command with `--write`.

Do this in a test project with a test key first. With a live key the script stops before any call unless you also pass `--allow-live`. Use `--collection` if your customer store does not use `stripeCustomers`. The run stops at the first rate limit answer, when the key is refused, or when the mapping can no longer be read; run it again, with the `--start-after` value it prints to skip what is done. Customers that are already tagged are not written again. Afterwards, follow the installation guide's order of steps for subscriptions stored before the tag.

## Find deleted users that are still billed

A user-deleted event that is dropped (no retry on the trigger, a fault longer than the retry window) and a bulk `deleteUsers` (which fires no event) leave the user's customer mapping and Stripe subscriptions in place, so the deleted user goes on being billed. `createDeletedUsersCheck` finds them. Run it from trusted server code, for example a scheduled function or a script:

```js
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

initializeApp();
const check = createDeletedUsersCheck({ store: customerStore, auth: getAuth() });
const report = await check(); // { checked, gone, unchecked, ended, erased, changed, failed, endedUsers, erasedUsers, failedUsers, skippedCustomers, stopped, next }
```

- **It only reports by default.** It reads the customer mappings, asks Auth for the user ids 100 at a time (the limit of `getUsers`, [Firebase Admin SDK reference](https://firebase.google.com/docs/reference/admin/node/firebase-admin.auth.baseauth.md#baseauthgetusers)) and lists the ids that Auth says are gone in `gone`. Nothing is ended.
- **If you use the [user erasure](user-erasure.md), erase a reviewed user instead of ending billing.** `endBilling` removes the customer mapping and keeps the user's records, and the check then no longer lists the user, also when an erasure of that user had not finished. Read the report, check the ids in `gone` yourself, then run again with `erase: { users: reviewed, eraseUser: erase }`, where `reviewed` holds the ids you confirmed and `erase` is your function from `createUserErasure`. It is off unless you pass it, and `endBilling` may not be passed with it. For each reviewed user that Auth still says is gone at a second look the check calls `erase({ data: { uid } })`, one user after another, behind the same guards as `endBilling`, described below. The function does what you built it to do (see [what it removes](user-erasure.md)), and **this cannot be undone.** `erased` counts the calls that finished; a call that fails counts in `failed`, and the kit's erasure keeps the mapping of that user, so the next run lists the user again. **If your erase function was built with `cancelSubscriptions: false` and without `deleteStripeCustomer`, a finished erasure removes the mapping while the user goes on being billed, and the check no longer lists that user.** End the billing of such a user yourself. `endBilling` has no such setting: it ends billing before it removes the mapping.
- **Ending billing needs a list that you reviewed.** Read the report, check the ids in `gone` yourself, then run again with `endBilling` set to the ids you reviewed and a `stripe` client from `createErasureStripeClient`. The check looks each of those users up once more just before acting on it, and only for a user that Auth still says is gone it runs the same step as the user-deleted handler: open Checkout Sessions are expired and subscription schedules and subscriptions are canceled at once, with no final invoice and no refund, then the mapping is removed. **This cannot be undone.** A user that exists again, or that the second answer does not name, is left alone and counted in `changed`.
- **The check cannot tell a deleted user from a wrong setup.** Auth only says "not found" for an id that is missing from its answer, so an Auth object for another project, the Auth emulator host variable (`FIREBASE_AUTH_EMULATOR_HOST`) or an empty answer makes every user look gone. For that reason nothing is ended or erased, and `stopped` says why, when no user was found alive (`no_user_found`) or when more users are gone than `maxGone` (`too_many_gone`, default 50). Read `gone` first: a long list is a sign of a wrong setup.
- **Users of an Identity Platform tenant are not seen by `getAuth()`.** A project-level `getAuth()` does not cover the users of an Identity Platform tenant ([managing tenants](https://cloud.google.com/identity-platform/docs/multi-tenancy-managing-tenants)), so with tenants every tenant user looks gone. Pass an `auth` of your own that asks the project and then each tenant (`getAuth().tenantManager().authForTenant(id)`) before it answers "not found". The claims hook and the erasure of a claim have the same limit: they get `auth/user-not-found` for a tenant user and set or clear nothing, so pass them the Auth of the user's tenant.
- **The report names who was handled.** `endedUsers`, `erasedUsers` and `failedUsers` list the user ids that billing was ended for, that the erase function finished for and that failed in this run, so a `failed` of 2 tells you which two; the next run lists a failed user again. `skippedCustomers` adds up the customers the erase function left alone because nothing proved they belong to the user (its answer, or its `ErasureIncompleteError`), apart from `failed`. The ids are in the returned report only: the check never writes one to a log, so do not log the report.
- **A failed lookup never means "gone".** An Auth error, a lookup that takes longer than `timeoutMs`, an answer that does not name the user, or a user id that is not valid is counted in `unchecked`, and nothing is ended for it. A gone user whose billing could not be ended stays in the store and is counted in `failed`; the next run tries again.
- **A large base can be checked in parts.** Pass `maxMappings` to read at most that many mappings in one run, and the report's `next` is the cursor to pass as `startAfter` to the next run; `next` is `null` when the run reached the last mapping. For example `const part = await check({ maxMappings: 5000 }); if (part.next !== null) { /* later: */ await check({ maxMappings: 5000, startAfter: part.next }); }`. Without them a run reads every mapping, as before. The cursor belongs to the store (the Firestore store's is a document id, not the user id), so keep it as it is and do not write it to a log. A custom store must accept `startAfter` in `listMappings` and give every mapping a `cursor` that is a string, and it must order its mappings by the bytes of that cursor, as Firestore orders document ids; a run fails with a clear message when a store lists from the start instead, or gives a mapping no string cursor.
- **Rough sizes.** Each Auth lookup asks for 100 mappings, so 1,000 mappings take 10 lookups and 1,000,000 take 10,000, one after another, and the Firestore store reads one document for each mapping. A lookup that runs past `timeoutMs` (30 seconds by default) is counted as unchecked. As an example only, not a measurement: if one lookup takes 200 ms, a run of 5,000 mappings is 50 lookups, about 10 seconds. Time one of your own runs, then pick `maxMappings` so that a run stays well inside the time limit of the function that runs it. Ending billing adds several Stripe calls for each gone user.
- **The guards on ending apply to each run on its own.** A run that covers part of the mappings checks `maxGone` and "no user was found alive" against its own part only, so a part in which every user looks gone ends nothing. To end billing, run with the same `startAfter` and `maxMappings` as the run whose report you reviewed: a user you reviewed who is outside the part counts as `changed` and is left alone.
- **It is safe to run again.** A user whose mapping was removed is not listed again. The user ids in `gone` are for your own code: do not write them to a log.

### What to do with the lists of gone ids

- **`gone` from the deleted-users check** lists user ids that Auth says are gone. They are for your own review, not for a log. Read them, check each one, and act only on the ones you reviewed: with the user erasure pass them to the check as `erase.users`, and without it as `endBilling`, as above. Leave the others: the next run lists them again until their mapping is removed.
- **`gone` from the display refresh** lists product ids that Stripe does not know at all: a product deleted while no event reached the kit, or an id of another account or mode. An archived product is still known to Stripe, so its document is removed and it is not listed. The refresh keeps the document of a listed product; for one you know was deleted, remove it with `display.replace(id, null)`, and check the others in the Dashboard. The scheduled example `refreshCatalogueDaily` in `examples/scheduled-backfill` (in the repository, not in the package) runs the refresh every day and logs a warning for each non-empty `gone` list. See [the client-readable catalogue](client-readable-catalogue.md).
- **`reconciled.goneIds` from the catalogue reconcile** lists product and price ids that your store holds as active and that Stripe no longer has (a delete whose event was missed). They stay active in your store, and the kit does not change them. For each id, check in the Stripe Dashboard that it is archived or deleted, then mark or remove it in your own catalogue store.

## Order of stored state

Stripe does not deliver events in the order they were made ([event ordering](https://docs.stripe.com/webhooks)), so a handler fetches the object from Stripe for each event, and the store decides whether that fetch may be written.

**Subscriptions, also those with no user.** The sync reads the record's revision, then fetches the subscription, then writes only if the revision is unchanged, in one transaction. Firestore's page says that all reads and writes of a transaction can be taken to happen at its commit time ([transaction serializability and isolation](https://firebase.google.com/docs/firestore/transaction-data-contention)). When the record changed meanwhile, the sync logs `conflict`, fetches again and tries again; after five attempts the delivery fails (`WriteConflictError`, answered 500), so that Stripe sends the event again. No clock is compared. A `canceled` state replaces another status whatever the revision and is never replaced by one; between two canceled states the revision decides. The record of a subscription with no user (the unlinked store) follows the same rule. After writing one, the sync looks at the subscription record's revision again and starts over when it changed, so that a fetch that saw no user does not leave a record behind once the user is stored.

**Payments and Checkout sessions** follow the same rule, with their own final states. A `succeeded` or `canceled` payment and a `complete` session replace an unfinished record whatever the revision, and are never replaced by an unfinished state (`stale`). When the stored and the new state are both final, such as two writes of a `succeeded` payment or of a `complete` session, the revision decides, so a fetch made earlier cannot overwrite later fields. A session's trial claim is given back after the session is recorded, and only the claim that the session carries ([upgrade note](#upgrade-note-trial-claims)).

**Entitlements** follow the same rule. The handler reads the customer to learn the user, then reads the record's revision, then lists the active entitlements, and writes the list only on that revision. Emptying the records of a deleted customer is final: it happens whatever the revision, gives each record a new revision, and no later write for that customer is taken (`stale`); a later customer of the same user is written on the revision as usual.

**Invoices** follow the same rule, the upcoming preview under `upcoming_<subscription id>` too. When Stripe has no next invoice, the preview is removed on the same rule, so a preview written after that fetch began stays, and a preview fetched before the removal does not bring it back. A `paid` or `void` invoice replaces an unfinished one whatever the revision and is never replaced by one; between two final states the revision decides.

**Refund and dispute flags**, on a payment or an invoice document, have one revision for the refund fields and one for the dispute status, so a refund, a dispute and the write of the payment or invoice itself do not disturb each other. The handler first reads the charge or dispute to learn the document, then reads the revisions and asks Stripe again, and writes what that second answer says. These fields have no final state: a refund can fail and a dispute can change, so the revision always decides. Flags that only go up (`disputed`) need no revision.

**A flag that waits for its payment document.** A refund or dispute event for a payment with no document answers `500`, so that Stripe delivers it again. Stripe retries for up to three days in live mode, and three times over a few hours in a sandbox ([webhooks](https://docs.stripe.com/webhooks)), and the kit waits up to a week from the charge. So when the document is still missing after Stripe's last try, the plain endpoint has recorded nothing and the flag is not set. Stripe still lists that event as undelivered for 30 days ([undelivered events](https://docs.stripe.com/webhooks/process-undelivered-events)): once the payment document exists, run `createBackfill` (see "Recover missed events" above) and the same event sets the flag. An event older than 30 days cannot be listed; for that payment, read the refunds and the disputes from Stripe with your own script and set the flags. The queued endpoint keeps the record `queued` while the job waits, and a scheduled `createQueuedEventReplay` puts it back on the queue until the week is over.

**Bursts for one record can answer 500.** An attempt is lost when another writer changes the record during its fetch, so many events for one record at the same moment can use up all five attempts. That delivery answers 500 with `WriteConflictError` and records nothing for the event: it relies on Stripe delivering it again. Stripe says it retries for up to three days with an exponential back off in live mode, and three times over a few hours in a sandbox ([automatic retries](https://docs.stripe.com/webhooks)). With the queued flow Stripe has already been answered, and the job is retried as your task queue is set up (see below for a job that runs out of attempts). If Stripe's retries run out, a subscription record is repaired as below; another record is written by the next event for it.

- **Assumption, not verified:** a fetch from Stripe that starts after a change returns that change. The order rests on it, and no Stripe statement that promises it was found; only the webhooks page was searched.
- Each of these writes needs one more document read; a subscription with an unlinked store needs two, and a read after writing an unlinked record. Each conflict costs another fetch. A refund or dispute event also costs one more Stripe request, and a flag on a subscription invoice reads both documents' revisions and asks Stripe a third time.
- A custom subscription store must provide `revision(id)` and `upsert(snapshot, fetchedAtMs, expected)`, and a custom unlinked store `revision(id)` and `put(record, expected)`. A custom payment, session or invoice store must provide `revision(id)` and `apply(id, state, expected)`; an invoice store can also provide `removePreview(id, expected)`, without which a preview that no longer applies stays stored. A custom entitlement store must provide `revision(uid)`, `apply(uid, state, expected)` and `clearCustomer(customerId, observedAt)`, and a custom flag store `revision(id)`, answering `{ refund, dispute }`, and `applyFlags(id, flags, expected)`. A custom catalogue store must provide `productRevision(id)` and `priceRevision(id)`, and its `applyProduct(id, state, expected)` and `applyPrice(id, state, expected)` take that revision and answer `written`, `stale` (the object is already deleted) or `conflict`. A custom customer record store must provide `revision(customerId)`, `apply(customerId, state, expected, taxIds?)` and `applyTaxIds(customerId, state, expected)`, which answer `written`, `stale` (the customer is deleted) or `conflict`, and `markDeleted(customerId, observedAt)`, which needs no revision.
- Deploy all functions that write these records together. An instance of an earlier version still orders by its clock and ignores revisions, so the rule holds only once none is left. Stored documents need no migration.

**The catalogue** (products and prices) follows the same rule: the handler reads the record's revision, fetches the product or price, and writes only if the revision is unchanged, else it fetches again, up to five times. A product or price that a deletion event (`product.deleted` or `price.deleted`) names and Stripe no longer has is written as a tombstone over a record that is not deleted, whatever the revision. For any other event, and in the sync, an answer of nothing leaves the stored record as it is, so a key of another account or sandbox cannot mark a record deleted. A deleted record is never written again; the sync counts the active items it finds for such a record in `deletedRecords`. `syncCatalogue` only lists to find the ids; it then reads, fetches and writes each item one at a time exactly as the handler does, so it needs a client with `retrieve` as well as `list` (`createCatalogueStripeClient` has both) and makes one more Stripe request per item. A run fails with `WriteConflictError` if one record keeps changing; what it wrote stays, and a later run finishes.

**Customer records** follow the same rule, with one revision for the customer fields and the tax ID list together: a tax ID event, which lists the customer's tax IDs, and a customer event write only if the record still has the revision read before their fetch, else they fetch again, up to five times. A write that would change nothing, because the record already holds the same fields and tax IDs, is not made and leaves the revision and the times as they are, so repeated events for an unchanged customer do not hold each other up. A deletion needs no revision: it marks a stored record deleted whatever its revision, and a deleted customer is never brought back. Many events for one customer at the same moment can use up the five attempts; that delivery answers 500 and is sent again.

**Queued flow: a job that runs out of attempts.** The endpoint answered Stripe `200` before the job ran, so do not count on a Stripe retry ([webhooks](https://docs.stripe.com/webhooks)). The record stays `queued` in the ledger. Run `createQueuedEventReplay` on a schedule (see the queued flow in the installation guide): it finds records that stayed `queued` longer than its minimum age, fetches each event from Stripe again and puts it back on the queue, and the worker completes the record. Stripe keeps events for 30 days, so an older record cannot be replayed; for one of those, send the event again to the queued endpoint while Stripe still allows it ([resending](https://docs.stripe.com/webhooks)). The backfill leaves an event that already has a record alone.

**Queued flow: how many records a replay takes, and records it gives up.** One run replays at most `maxEvents` records (default 100, at most 1000), oldest first, and later runs take the rest; raise `maxEvents` to clear a large backlog faster. A replay that cannot succeed by waiting (Stripe no longer has the event, or it returns another id or type than the record's) is counted on the record as `replayFailures`, with `replayLastError` holding only an error class or a fixed code such as `replay_unavailable`, never message text or an id. A failed fetch or enqueue, or an event of the other mode, is not counted, so an outage or a wrong key never gives records up. After 5 such replays the ledger no longer lists the record, so it stops taking a place in each run; the replay logs `replay_given_up` once and the record stays `queued`. The replay also counts each event it puts back on the queue as `replayAttempts` and keeps the time of the last one as `replayLastAt`. It replays a record again only after a wait that grows with the replays it has had: 1 hour after the first, 2 hours after the second, then 4, 8 and 24 hours (`REPLAY_SPACING_HOURS`). A run that comes sooner leaves the record alone, so a schedule of once an hour does not use the replays up in five runs. A record still `queued` after 5 replays is one whose handler keeps failing: the first run that finds it due gives it up (it logs `replay_given_up` once, puts nothing on the queue, and the ledger no longer lists it), so it cannot hold back newer records. **How long a fault can last:** with a run at least once an hour, a record is given up about 39 hours (a day and 15 hours) after its first replay, which is 1 + 2 + 4 + 8 + 24 hours of waiting plus the time to the next run; a fault that is mended sooner than that loses nothing. When at least 5 records are at the limit and they are most of the records a run lists, or at least 5 other listed records were replayed and are still `queued` (a healthy worker would have finished them, so younger records do not hide a fault), the run gives none up and logs `replay_give_up_held` once: that points to a fault in the worker, not in the records. It replays the oldest 3 of them without counting the replay, and marks the others as seen, so each held record is looked at once a day and held records never fill every place of a run, and newer events are still replayed. Fix the worker, then call `requeueGivenUpEvents(ledger)` to take the held records back at once; without it the 3 oldest are tried again each day. When fewer than 5 records at the limit are listed they are given up like any other. To list the records the replay gave up or holds (a record that has had its 5 replays counts as both), call `findGivenUp(limit)` on the ledger: it answers the id, type, time received, `replayFailures`, `replayAttempts` and `replayLastError` of each, oldest first. To try them again once you have fixed the cause, call `requeueGivenUpEvents(ledger, { maxEvents })` from trusted server code: it clears the counts of up to `maxEvents` given-up records (default 100, at most 1000) and puts nothing on the queue itself, so the next run of the replay takes them as new. Stripe keeps events for 30 days, so a record older than that is counted by the replay as unavailable. To do it by hand, open the ledger collection (`stripeEvents` by default) in the Firestore console and filter `outcome` equal to `queued`, then look for `replayFailures` of 5 or `replayAttempts` of 5 or 6, delete the fields `replayFailures`, `replayLastError`, `replayAttempts`, `replayLastAt` and `replayWaitingAt` to try a record again, or delete the document to drop it, or leave it until `expiresAt` lets the time-to-live policy delete it. A record whose handler is waiting for something that is not there yet (a refund or dispute whose payment document is not written yet) is marked `replayWaitingAt` and logged as `event_waiting`; the replay puts it back about once an hour without counting `replayAttempts`, so it is not given up before the handler's one-week rule applies. Every run still reads all `queued` documents (1,000 at a time), so clear the ones you do not need to replay.

### Repair a stale subscription record

A record that an earlier version left old is corrected by the next event for the subscription. To find a stale record, compare the stored status, prices and period end with the subscription in Stripe. To repair it, run the sync for its id from trusted server code, with the same options as the webhook's subscription handlers, so that the same store and hooks are used. The handler reads only the subscription id from what it is given and fetches the rest:

```ts
const handlers = createSubscriptionHandlers({
  ...subscriptionOptions,
  log: (entry) => console.log(entry.code),
});
await handlers['customer.subscription.updated']({
  id: 'evt_repair',
  type: 'customer.subscription.updated',
  livemode: false, // the mode of the key: false for a test-mode key
  data: { object: { id: 'sub_REPLACE_ME' } },
});
```

`written` means the record now holds what Stripe has, and the `afterWrite` hook has run. This is tested on the memory store and, with a pretend source, on the Firestore emulator; it has not been tried on a deployed project.

## Upgrade note: trial claims

Each trial claim now has an id. Checkout writes it into the metadata of the session that carries the trial (`trialClaimId`), a replacement session and the payment sheet take it over with the trial, and an expired session frees only the claim with its id. A second or late delivery for an earlier session therefore cannot free a claim made since.

- **Breaking, custom trial stores:** `claim(uid, priceId, claimId)` records the id, and `release` is replaced by `releaseClaim(uid, priceId, claimId)`, which frees the claim only when the stored id equals the one given, and with `undefined` only a claim stored without an id. The kit refuses a store without `releaseClaim`. A store that ignores the id keeps the earlier fault.
- **Claims stored before the upgrade** have no id and need no migration. A session without a claim id, made before the upgrade or replacing such a session, can free them. No session that carries an id can, and a session without one frees no claim made after the upgrade. So only a claim from before the upgrade can still be freed by a repeat delivery for another earlier session of the same user and price.
- Deploy all functions that use the trial store together. An instance of an earlier version frees a claim by user and price alone.

## Upgrade and roll back

Upgrade one version at a time, and read what changed before you deploy:

1. Read the changelog in the repository (not in the package) from your version to the new one. Each version has an "Upgrade notes" block that gathers what to do: custom stores, the webhook endpoint, key permissions and stored fields. An entry marked "Breaking" says what to change before or with the deploy; the trial claim change is in [the upgrade note above](#upgrade-note-trial-claims).
2. Update the package. For a kit installed by name, see [updating](function-kit.md#updating) on the function kit page; for a library in your own functions, install the version you have checked with `npm install <package>@<version> --save`.
3. Deploy every function that writes the same records together. An instance of an earlier version may order its writes by its own clock and ignore revisions, so the ordering rule holds only once no earlier instance is left. Check in the changelog which versions use revisions.
4. Check the webhook endpoint in the Stripe Dashboard: its recent deliveries should answer `200`.

No stored record carries a format version. Stored documents need no migration. No list of versions that are safe to go back to exists, so before a rollback, read the breaking entries of the changelog between the two versions.

To roll back, deploy the earlier source with the Firebase CLI as usual. The records the later version wrote stay in Firestore. Deploy every function that uses the trial store together, because an earlier version frees a trial claim by user and price alone.

## Watch upstream changes

`scripts/upstream-watch.mjs` (in the repository, not in the package) reads ten public sources and opens one GitHub issue, labelled `upstream-change`, for each new change: the release feeds of stripe-node, firebase-functions, firebase-tools and firebase-admin, the Firebase blog feed, the Stripe API changelog and upgrade notes, the Firestore release notes, the Firebase release notes and the Firebase Extensions docs index. Each issue says what changed, links the source, names the part of the kit it may affect and gives the date it was read. See `okf/concepts/upstream-watcher.md` (in the repository, not in the package).

- Try it without writing anything: `node scripts/upstream-watch.mjs --dry-run`. It reads the public pages and, through the `gh` command you are signed in with, the existing issues (read only), and prints what it would open.
- A real run (`node scripts/upstream-watch.mjs`) needs `gh` signed in with permission to write issues. It creates the `upstream-change` label if it is missing and opens at most five issues per run.
- **The weekly workflow.** `.github/workflows/upstream-watch.yml` (in the repository, not in the package) runs the script every Monday at 06:43 UTC and can be started by hand (Actions, upstream-watch, Run workflow). Its job token has only `contents: read` and `issues: write`, it uses no secret, and it opens at most five issues per run. A scheduled run only prints what it would open, like `--dry-run`, unless the repository variable `UPSTREAM_WATCH_LIVE` is set to `true`; a run started by hand has the input `dry_run`, on by default, and opens issues only when it is switched off. Turning it live is the owner's decision, made after reading a dry run.
- It writes nothing to the repository: what it has already reported is remembered in the issues themselves, by a marker comment in each body, open or closed.
- Prereleases of the release feeds and anything dated before 19 November 2026 are not reported. A page without dates gets one issue that records its current headings, and another only when those headings change. Every read asks for English; a page whose headings come back in another script than the recorded ones is logged as not compared and opens nothing.
- A source that cannot be read in three runs in a row gets one issue; the count is kept in one issue titled "Upstream watcher status".
- To see which part of the kit a change may touch, add `--drafts <folder>`: a draft impact note (areas, files, tests, a suggested test and a severity) is saved there for each change the run chose. `node scripts/upstream-impact.mjs --items <file.json> --out <folder>` does the same for a saved list. The drafts are local files; nothing is filed and no code is changed.
- Fetched text is never run. It is stripped of markup, links, mentions and issue references and cut short before it reaches an issue.

## Weekly digest

`npm run digest` prints a short digest to standard output and writes nothing into the repository: redirect it to a log you keep outside the tree. It joins the scorecard in offline mode (every reading that cannot be had stays `unknown`, with its reason, never zero), the saved mutation counts (`no report yet` when `reports/mutation/mutation.json` (in the repository, not in the package) does not exist), and, with `--github`, the last run of the `upstream-watch` workflow (id, conclusion, date), the number of open issues labelled `upstream-change` (a count, no titles) and the open `retro` issues by number and title with a count of the closed ones. Without `--github` nothing touches the network and those parts say they were not read. `gh` is used with read calls only.

The review log at the end gives, for the scorecard, the upstream watch and the mutation survivor count, the date each last produced output. An input that has produced none for more than four weeks is flagged `review: unused`; the digest only flags and never removes anything. `--previous <file>` reads an earlier digest so that an input that gave nothing this week keeps its last date. Tested with fake `gh` answers and fake files.

## Errors from Stripe

An error that the Stripe library raises keeps Stripe's message, body and headers as Stripe sent them. Stripe's [error reference](https://docs.stripe.com/error-handling) lists the fields (`code`, `doc_url`, `message`, `param`, `request_log_url` and `type`); it does not say whether a message can repeat a key, so the kit does not assume it cannot.

The kit's own boundaries do not carry that text out. The webhook answers with and logs only fixed codes, the error class and the error code, never the message. The function kit's callables answer with fixed codes.

Some functions rethrow a Stripe error to your own code unchanged, for example a sync or a payment-sheet call. Do not log such an error whole, and never log a key. Removing key text from those errors would change the error shape the kit gives its callers, so it is an accepted limit.

## A burst of events from Stripe

A bulk change in Stripe, such as an import or a price change on many subscriptions, arrives as a burst of events. Handling an event can make Stripe reads, and those reads share the rate limit of the account with your checkout ([rate limits](https://docs.stripe.com/rate-limits)). Many webhook instances at once spend that limit faster. With the function kit, `WEBHOOK_MAX_INSTANCES` caps the instances of the webhook function ([manage functions](https://firebase.google.com/docs/functions/manage-functions)). With the cap reached, further requests wait for an instance and a request that waits too long is refused, so Stripe retries the delivery later. A cap too low delays events; a cap too high leaves the burst unlimited. It is not set by default, and the kit then adds no cap of its own.

## Check the webhook endpoint

A webhook endpoint that lacks an event type, sends events in another API version or is disabled looks the same as silence: nothing arrives, and nothing says why. `npm run webhook:check` compares one endpoint with what the kit runs. You run it yourself; nothing in the repository calls Stripe for it.

1. In the Stripe Dashboard, create a restricted key that can only read webhook endpoints ([restricted API keys](https://docs.stripe.com/keys/restricted-api-keys)). Put it in your shell as `STRIPE_WEBHOOK_CHECK_KEY`, never in a file. The script refuses a secret key.
2. Run it with the parts you use (the names in the table "Events to enable" of the [installation guide](installation-guide.md)) and the address or id of the endpoint:

```sh
npm run webhook:check -- --parts createPaymentHandlers,createSubscriptionHandlers --url https://example.com/stripeWebhook
```

It lists each difference and exits with 1 if there is any: the endpoint is not enabled, its API version is not the one the kit pins, an event type of your parts is missing, or an event type of no part you chose is enabled. It sends only read requests and prints no key.

## Logs

The kit's logs carry fixed codes (for example `duplicate`, `handler_skipped`, `processing_failed`, `invalid_job`, `replay_enqueued`, or a signature refusal) and the following Stripe identifiers: the event id and the event type on webhook, queued and worker log lines, and the subscription id on subscription sync log lines. Subscription sync also logs how many unlinked subscriptions it kept. The Stripe API version the event carries and the version the kit expects are logged on a version mismatch, and the error class and code of a failure are logged when the error carries them. No key, secret, signature, request body, email, name or card data is logged.

Stripe's identifiers are not secrets, but they identify customers' Stripe objects. Keep the logs access-controlled: only the people and services that run the kit should read them, and keep them no longer than your own retention rules allow.

## Deployment notes

Seen in a deployment on one test project; your project may differ.

- The deploying account needs these APIs enabled: Cloud Functions, Cloud Build, Artifact Registry, Cloud Run, Secret Manager, Cloud Tasks, Eventarc (asked for with any second-generation function, also an HTTPS one), Cloud Billing, Firebase Rules, Firestore, Identity Toolkit, Cloud Resource Manager and Service Usage. An account that may not enable APIs stops at the first missing one.
- A `file:` dependency on the packed kit must point inside the functions folder (`file:./kit.tgz`). A path outside it is not uploaded and the cloud build fails.
- A deploy account without a role that administers Artifact Registry repositories ends with "could not set up cleanup policy", and old function images stay until they are deleted.
- A time-to-live policy covers one collection group, so a ledger collection with another name needs its own. A new policy took several minutes to become active.

## Uninstall and clean up

The kit deploys nothing and has no uninstall hook: removing the package deletes nothing in Firebase or Stripe, and the only deletes the kit makes are the removal of a user's customer mapping by the optional user-deleted handler (which first cancels the user's subscriptions in Stripe unless told not to), the removal of an unlinked-subscription record once its subscription is attached to a user or Stripe no longer has it, the removal of a stored upcoming-invoice preview once Stripe has no next invoice for its subscription, and the optional erasure function (`createUserErasure`, off unless you wire it), which removes the records of a user you name from the collections listed in [user-erasure.md](user-erasure.md) and, only when `deleteStripeCustomer` is set, that user's Stripe customer; it never deletes another document, a customer or an endpoint.

An installed function kit (`firebase functions:kits:install`) is removed one instance at a time with `firebase functions:kits:uninstall --instance INSTANCE_ID`, which removes that instance's functions and its config folder. The uninstall leaves three things behind:

- the instance's secrets, named `kit-INSTANCE_ID-` followed by the name the code declares (for example `kit-INSTANCE_ID-STRIPE_API_KEY`); remove them with `firebase functions:secrets:destroy NAME` after the uninstall, and delete any secret still listed in Secret Manager with `gcloud secrets delete NAME`;
- the source archives uploaded for the instance's functions, in the function source buckets in Cloud Storage; check the buckets and delete the instance's archives;
- the Firestore collections and rules entries, as described below.

To clean up a test project, remove:

- the webhook endpoint in the Stripe Dashboard (or `DELETE /v1/webhook_endpoints/{id}`);
- the functions you deployed with it (`firebase functions:delete NAME`, and take them out of the source): the webhook function, the checkout function, the Auth user-created function and any backfill or catalogue sync function;
- the function secrets for the Stripe test key and the endpoint signing secret (`firebase functions:secrets:destroy SECRET_NAME`, after no deployed function uses them);
- the time-to-live policy on `stripeEvents` (`gcloud firestore fields ttls update expiresAt --collection-group=stripeEvents --disable-ttl --database='(default)' --project=<project id>`);
- the collections the kit wrote, if you want the data gone: `stripeEvents`, `stripeCustomers`, `stripeTrials`, `stripeBackfillState`, `stripeErasedUsers`, `stripeCustomerRecords`, `stripeSubscriptions`, `stripeUnlinkedSubscriptions`, `stripePayments`, `stripeCheckoutSessions`, `stripeInvoices`, `stripeEntitlements`, `stripeProducts` and `stripePrices` (default names). All of it is kept until you delete it;
- the `subscription` custom claim (or your `claimName`) on users, if you used the claims hook.

If you used the queued flow, also remove its Cloud Tasks queue (named like the worker function), which `firebase functions:delete` leaves (`gcloud tasks queues delete QUEUE_NAME --location=REGION --project=<project id>`) and, for a ledger collection with a name other than `stripeEvents`, its own time-to-live policy. `firebase functions:secrets:destroy` can leave the empty secret, which `gcloud secrets delete SECRET_NAME` removes. After deleting functions, check for left-over container images in Artifact Registry and source archives in the function source buckets (what the test runs found is in `okf/playbooks/uninstall-and-clean-up.md`).

The customers, subscriptions and payments in Stripe also stay until you delete them there. The order, the details and what each collection holds are in `okf/playbooks/uninstall-and-clean-up.md`.
