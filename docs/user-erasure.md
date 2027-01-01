# Erasing a user's payment data

The erasure function (`createUserErasure`) cancels one user's subscriptions, removes the Firestore records the kit keeps for that user, clears the kit's custom claim when you pass `claims`, and can instead delete the user's Stripe customer. It is for apps that must honour deletion requests. It is optional and off until you wire it in.

**Read first: erasing a user cancels their subscriptions, and this cannot be undone.** It is on by default, so that a deleted user does not go on being billed; the function needs a Stripe client for it. A canceled subscription cannot be started again ([cancel a subscription](https://docs.stripe.com/billing/subscriptions/cancel)). Set `cancelSubscriptions: false` to leave Stripe as it is: the user then goes on being billed, the billing portal can no longer find their customer, and ending the subscriptions is yours to do.

`createCustomerOnUserDeleted`, the smaller handler that only removes the customer mapping, cancels in the same way before it removes the mapping, with the same `stripe` and `cancelSubscriptions` options. When the other records must go too, use the erasure function instead of it. The smaller handler removes the mapping even if an erasure of the same user has not finished, so do not run both on one deletion if you rely on finding [unfinished erasures](#finding-erasures-that-never-finished).

## What is ended at Stripe

Before anything is removed, for each customer that is proven to belong to the user (see below), in this order:

1. every open Checkout Session is expired, so that it can no longer be paid ([expire a session](https://docs.stripe.com/api/checkout/sessions/expire));
2. every subscription schedule that is `not_started` or `active` is canceled, which also cancels its subscription ([cancel a schedule](https://docs.stripe.com/api/subscription_schedules/cancel));
3. every subscription that is not `canceled` or `incomplete_expired` is canceled at once, trials, unpaid and paused ones included ([cancel a subscription](https://docs.stripe.com/api/subscriptions/cancel)).

The three lists are read again afterwards. If anything is left, or any list could not be read, the run rejects with the step `cancelSubscriptions`, removes no record and keeps the mapping; a second run finishes the job and a run with nothing left to end changes nothing at Stripe. For a customer that is deleted already, the subscriptions are still read and any that is not over is canceled; Stripe does not list the sessions or schedules of a deleted customer, so an open session handed out before the deletion is not expired by the kit (by default it expires after 24 hours). A customer that Stripe does not know, for example because the key is of the other mode or of another account, also fails the step: fix the key, or take the record away by hand if the customer never existed.

**Money.** The kit cancels with `prorate` and `invoice_now` set to false, for schedules too, whose Stripe default is true: no final invoice is made, no credit is given for unused time and nothing is refunded. Refunds are yours to decide and to make. Stripe's pages say that canceling a subscription sets automatic collection off on its open and draft invoices ([cancel subscriptions](https://docs.stripe.com/billing/subscriptions/cancel)); those invoices are not voided and can still be paid or collected by hand. The same page says that pending invoice items, and usage reported in the billing period, can still be billed, and how to remove them: the kit does neither. Pages read 27 Nov 2026.

**Not covered.**

- Customers that nothing proves are the user's (`skippedCustomers`), and customers that the kit has no record of.
- Payments that are not subscriptions: a payment intent of the payment sheet that was handed out stays payable, and so does a one-off invoice.
- A subscription made after the run, for example by your own server code or in the Dashboard. Pass the erased-user store to the functions a user can call (below), so that an old sign-in token cannot start one.
- An event whose handler read the mark before the erasure wrote it and writes after the records are removed. Running the function again after the user's last events have arrived removes such a record.

## What it removes

| Collection (default name)       | Found by                      | What happens           |
| ------------------------------- | ----------------------------- | ---------------------- |
| `stripePayments`                | `firebaseUid`                 | documents deleted      |
| `stripeInvoices`                | `firebaseUid`                 | documents deleted      |
| `stripeCheckoutSessions`        | `firebaseUid`                 | documents deleted      |
| `stripeSubscriptions`           | `uid`                         | documents deleted      |
| `stripeUnlinkedSubscriptions`   | the user's customer id        | documents deleted      |
| `stripeEntitlements`            | the user id (the document id) | document deleted       |
| `stripeCustomerRecords`         | `firebaseUid`                 | documents deleted      |
| `stripeTrials`                  | `uid`                         | documents deleted      |
| `stripeCustomers` (the mapping) | the user id                   | document deleted, last |

The user's customer ids are found before anything is removed, from the mapping, the customer records, a search of Stripe's customers for the user id in their `firebaseUid` metadata, the subscriptions and the entitlement document. A malformed id is never used. The search finds a customer that was made but never got a mapping (the write was lost). It runs when the Stripe client has `customers.findByFirebaseUid`, which `createErasureStripeClient` has, and only a customer whose metadata is exactly the user id counts, because Stripe's search ignores case and user ids do not; a temporary fault (a rate limit, a server error, no answer) stops the run before anything is removed, so a retry finishes. If Stripe refuses the search for good (it answers 400, 403 or 404, as where search is not offered), the run carries on with the customers it can prove, logs `customer_search_unavailable` and sets `customerSearchUnavailable` in the result, so a customer that has no mapping and no record is not found there: check for one by hand. If you know search is not offered to you, pass `customerSearch: false` to skip it and reach the same result without the extra call. Stripe says search data can be a minute behind, so a customer made in the last minute may not be found: [Stripe search](https://docs.stripe.com/search).

**Two apps on one Stripe account.** The search matches the user id only, and the customer records of an app can hold the other app's customers (its webhook receives their events), so when two apps share an account and use the same user id, both can lead the erasure to the other app's customer. Pass the same `customerMetadata` that your checkout, payment sheet and Auth functions create customers with to `createUserErasure` and to `createCustomerRecordHandlers`. With it, the erasure acts on a customer that only the search or a customer record names only if Stripe's customer carries every entry exactly (same key, same text); the customer handlers write no record for a customer that lacks the entries (`not_own_customer`), and a record kept from before the setting still has to pass that check in Stripe. Any other found customer is left alone and counted in `skippedCustomers`. A customer that the mapping holds is erased as usual. Without `customerMetadata` the search result and the records are trusted as before, so set it whenever two apps share an account. Customers made before you set it do not carry the entries: when the mapping holds them they are erased as usual; when only the search or a record names them they are counted in `skippedCustomers` and not acted on, so look at that count after the first runs and end their billing by hand if they are the user's.

A customer id is acted on (its billing is ended, its unlinked subscriptions are removed, and its Stripe customer is deleted when you ask for that) only when it is proven to belong to this user: it is the id the customer mapping holds for the user, its customer record names this user in `firebaseUid` (and, when you pass `customerMetadata`, Stripe's customer carries every entry of it), or the customer's own `firebaseUid` metadata names this user in Stripe's search (and, when you pass `customerMetadata`, carries every entry of it exactly). An id found only through a subscription or the entitlement document, with no such proof (no record, a record that names another user or no user), is left alone and counted. The count is `skippedCustomers` in the result, in the log entry and on `ErasureIncompleteError`; it is a number, never an id. A non-zero count means that a record of this user pointed at a customer that nothing proves is theirs: look at it by hand. `stripeEvents` holds no user id (the kit keeps no event body) and is not touched. If you changed a collection name when you created a store, pass the same name in `collections`.

The kit's claim is cleared only when you pass `claims`: on the user it removes `subscription` by default, or the `claimName` you pass. The user's other claims are kept. A user who no longer exists in Auth has nothing to clear. Without `claims`, `claimsCleared` is false in the result and the Auth account keeps the paid claim, so the user's token carries it after its next refresh, for as long as the account exists, because the cancellation events of an erased user are skipped and nothing else clears it. Leave `claims` out only if you delete the account too, or clear the claim yourself.

## Set it up

```ts
import { onUserDeleted } from 'firebase-functions/identity';
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { defineSecret } from 'firebase-functions/params';
import {
  createErasureStripeClient,
  createFirestoreCustomerStore,
  createFirestoreErasedStore,
  createUserErasure,
} from '@dacks_developer/stripe-firestore-sync-kit/lib';

// This file can be loaded before the one that starts your other functions, so it starts the app itself.
initializeApp();

const db = getFirestore();
const auth = getAuth();
const stripeKey = defineSecret('STRIPE_KEY');
const erasedKey = defineSecret('ERASED_MARK_KEY'); // 16 or more characters; the handlers use the same one

// The Auth user-deleted trigger, imported as the installation guide imports it.
export const eraseOnUserDeleted = onUserDeleted(
  { secrets: [stripeKey, erasedKey], retry: true }, // retry: a run that could not finish is delivered again
  async (event) => {
    const erase = createUserErasure({
      db, // the Firestore of firebase-admin
      store: createFirestoreCustomerStore(db),
      stripe: createErasureStripeClient(stripeKey.value()), // cancels the user's subscriptions
      claims: { auth }, // pass it to clear the access claim (see above)
      // customerMetadata: { app: 'shop-a' }, // when two apps share one Stripe account: the value your other functions use
      // required: marks the user first, so that events skip them (see "Late events")
      erased: createFirestoreErasedStore(db, { key: erasedKey.value() }),
    });
    await erase({ data: { uid: event.data.uid } });
  },
);
```

Erasure checks the user id less strictly than the rest of the kit: any id of 1 to 128 characters without control characters is accepted, so records that were stored under an older, looser rule (for example an id with `+` or `/`) can still be erased. Those records are found by the `firebaseUid` or `uid` field they carry; the entitlement document, which is named by the id, is read only when the id can be a Firestore document id (no `/`, not `.`, `..` or `__name__`), because no such document can exist under another id.

The function reads only the user id from the event. It is never something a client may call: wire it to the Auth user-deleted trigger, or call it from your own trusted server code. Deleting many users at once with the Admin SDK does not fire the trigger, so call the function for those users yourself.

## Failures and retries

If the customers cannot be found (`discovery`) or their billing cannot be ended (`cancelSubscriptions`), nothing is removed. After that every step runs even if another failed, with one exception: if `stripeCustomer` or `unlinkedSubscriptions` failed, the customer records are kept, because a retry may have no other way to find the customer. A customer that an earlier run already deleted does not fail the retry. If any step failed, the function rejects with `ErasureIncompleteError`, which names the failed steps (`discovery`, `cancelSubscriptions`, `marker`, `stripeCustomer`, `unlinkedSubscriptions`, `customerRecords`, `subscriptions`, `payments`, `invoices`, `checkoutSessions`, `entitlements`, `trials`, `claims`) and nothing else. The mapping is kept until every step has worked, so the retry still finds the customer. A platform that retries a failed trigger, or a second call, finishes the job. A repeat run removes nothing and succeeds. The log holds fixed codes only (`erasure_done`, `erasure_incomplete`, `invalid_user`).

### Finding erasures that never finished

When the retries of the trigger are used up, nothing runs the erasure again by itself, and the erasure log holds no user id. An unfinished erasure keeps the customer mapping, so run [the deleted-users check](operations.md#find-deleted-users-that-are-still-billed) in report mode (without `endBilling` or `erase`): a user who has a mapping and is gone from Auth is listed in `gone`. Check each id, then run the check again with `erase: { users: reviewed, eraseUser: erase }`, which calls your erase function for those ids behind the check's guards. If that function was built with `cancelSubscriptions: false` and without `deleteStripeCustomer`, a finished erasure removes the mapping while billing goes on, and the check no longer lists the user. Do not pass them to `endBilling`: that removes the mapping and keeps the records, and the check no longer lists the user. The check reads the customer mappings only, so it does not list a user who never had one.

## Late events: the erased-user marker

A webhook event that arrives during or after the erasure can write a payment, invoice, subscription, customer record or Checkout session record again; cancelling the subscriptions itself causes such events. So `erased` is required: give the erasure and the handlers the same erased-user store, `createFirestoreErasedStore(db, { key })` (or `createMemoryErasedStore()` for tests):

```ts
const erased = createFirestoreErasedStore(db, { key: process.env.ERASED_MARK_KEY ?? '' }); // the secret of at least 16 characters
const erase = createUserErasure({ db, store, stripe, erased });
createPaymentHandlers({ stripe: paymentClient, payments, erased });
```

Pass it as `erased` to every part that writes a record for a user from Stripe data: `createPaymentHandlers`, `createInvoiceHandlers`, `createSessionHandlers`, `createCustomerRecordHandlers`, `createEntitlementHandlers`, `createFlagHandlers` and `createSubscriptionHandlers`. A test keeps this list equal to the parts of the kit that skip an event for lack of a user id, so a part added later cannot silently lack the check. Each of them, and `createUserErasure`, throws when `erased` is left out. Pass `erased: false` only when no user is ever erased: events then write the records of any user, an erased one too. The kit cannot check that the stores are the same one: use one collection and one key everywhere.

The erasure writes the mark first, before it removes anything, and keeps it. A handler that was given the store checks it before it writes: an event for a marked user writes nothing and is skipped with the reason `user_erased` in the event record. If the mark cannot be written the records are still removed and the run fails with the step `marker`, so a retry writes it.

**Why a mark is kept after erasure.** Erasure removes the person's records; the mark is what stops a late event from bringing them back. It must not become a way to find the person again, so it is not stored under the user id: the document is named by an HMAC-SHA256 of the user id under your `key`, and holds only a flag and a time. A plain hash of a guessable id could be reversed by trying ids; without the key the mark cannot be tied to a user, and clients cannot read or write the collection at all (`stripeErasedUsers`). Keep the key in a secret, never in Firestore or in code. Whoever holds the key and a candidate id can test whether that user was erased, so treat the key like any other secret.

**Rotating the key.** A different key finds none of the marks written under another. To rotate, pass the new key as `key` and the old one in `previousKeys`: a mark under an old key still counts and is written again under the new key the first time it is seen, and `clear` removes the marks under every key. Drop an old key only after the marks that matter have been seen once, or have been written again with `mark(uid)` from your own deletion log (the store keeps no list of ids, by design).

**Clearing a mark.** A mark is kept until it is cleared. If you create a new user with the id of an erased one, call `clear(uid)` on the store before that user's first payment, or pass the store to `createCustomerOnUserCreated` as `erased`: it clears the mark of a new user's id before it makes the customer, so their events are not skipped. Clearing sets the flag to false and deletes nothing.

Other limits: a subscription event for a customer that has no user id yet is kept as an unlinked record, and is attached later only if its customer is linked to a user who is not marked.

A Checkout session that claimed a trial and expires unused gives the claim back when `createSessionHandlers` is given the trial store (`trials`), so the user is offered the trial again; an expired session of an erased user releases nothing. The claim is given back after the session is recorded, so a delivery that fails before that gives nothing back, and only the claim that the session carries is freed.

## A sign-in token from before the erasure

Deleting a user does not end an ID token that the user's app already holds: Firebase's page says ID tokens are short-lived and last for an hour ([manage user sessions](https://firebase.google.com/docs/auth/admin/manage-sessions), read 26 Nov 2026). A call made with one could create a new customer for the erased id and take a payment that handlers with the store then skip. Give the same store as `erased` to `createCheckoutSession`, `createPaymentSheet`, `createSubscriptionSheet` and `createPortalSession`:

```ts
createCheckoutSession({ stripe, store, prices, successUrls, cancelUrls, erased });
```

A marked user is refused with `user_erased` before the customer store or Stripe is used, and the mark is read again before anything is handed out. A store that cannot be read answers `upstream_error`. Without the option these functions do not refuse an erased user.

What remains possible:

- A page url or client secret handed out before the erasure stays usable until Stripe expires it. A payment made with it is taken, and handlers with the store write no record of it.
- A user-created event delivered again after the erasure, which can happen when retries are on for that trigger, clears the mark and makes a customer: run the erasure again.
- A call that was already running when the mark was written can leave a customer, a customer mapping, a session or a subscription behind, although it hands out nothing. Running the erasure again removes the records the kit keeps.
- The function kit has no erasure and passes no store.

## What a default erasure leaves at Stripe

A default erasure ends billing (see above) and removes the kit's Firestore records. It does not delete the Stripe customer, so these stay at Stripe:

| What                                                | Left by a default erasure               | Why                                                                                                                                                                                                                                                                                                           |
| --------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The customer object and its id                      | Kept                                    | The kit deletes a customer only with `deleteStripeCustomer: true`.                                                                                                                                                                                                                                            |
| Email and address                                   | Kept, unchanged                         | The erasure makes no customer update.                                                                                                                                                                                                                                                                         |
| Saved payment methods                               | Kept                                    | The erasure makes no payment method call.                                                                                                                                                                                                                                                                     |
| Metadata: `firebaseUid` and your `customerMetadata` | Kept, unchanged                         | The erasure reads the metadata to find the customer and never writes it.                                                                                                                                                                                                                                      |
| Paid invoices, payments and refunds already made    | Kept, unchanged                         | The erasure makes no invoice, payment or refund call.                                                                                                                                                                                                                                                         |
| Open and draft invoices of the subscription         | Kept; Stripe stops automatic collection | Cancelling the subscription sets `auto_advance` to false on that subscription's open and draft invoices, so they are not collected automatically and no automatic reminder is sent. They can still be paid or emailed by hand ([cancel subscriptions](https://docs.stripe.com/billing/subscriptions/cancel)). |

Stripe's [customer deletion](https://docs.stripe.com/api/customers/delete) reference describes what deleting the customer removes. Nothing here claims that the data is gone from Stripe, so ask Stripe about your own legal duties.

## Deleting the Stripe customer (off by default)

Set `deleteStripeCustomer: true` to delete the user's Stripe customer. Unless `cancelSubscriptions` is false, the kit first ends everything as described above, and deletes the customer only when nothing is left: Stripe's reference speaks of active subscriptions only, so nothing rests on what a deletion cancels. A restricted key therefore needs the permissions of the cancellation too, and a customer that Stripe does not know is not counted as deleted. With `cancelSubscriptions: false` the kit only deletes. In test mode a deletion on its own canceled active, trialing, incomplete, past due and paused subscriptions, left an open Checkout Session open, and left a running schedule reading `active`, which Stripe refused to cancel as already canceled and on which a test clock billed nothing more in 75 days; unpaid subscriptions were not tried. Read this first:

- Stripe's reference says deleting a customer "Permanently deletes a customer. It cannot be undone." and "Also immediately cancels any active subscriptions on the customer." It also says it removes the customer's saved card details and prevents further operations on the customer.
- Stripe's page says that deleted customers "can still be retrieved through the API in order to be able to track their history". It does not say what else Stripe keeps, for how long, or how to make a data deletion request, and nothing here claims that the data is gone from Stripe. Ask Stripe about your own legal duties.
- The client takes a secret or restricted key of test or live mode. A customer that Stripe has deleted already counts as deleted, so a repeat is harmless.
- The kit's customer handler marks an existing customer record deleted when Stripe sends `customer.deleted`; the erasure has already removed that record, so no record is written.

## Checked

- Unit tests with a fake database and a fake Stripe client cover each collection, another user's data staying, more than one page of documents, the claim, the optional customer deletion, a failure followed by a retry, repeats, and that no log or error holds an id or a message.
- An emulator test fills every collection through the kit's own stores for two users, erases one, and checks that only that user's documents are gone.
- Tests against the Stripe test API cover the customer deletion, and the cancellation of an active, a trialing and an incomplete subscription, of both kinds of schedule and of an open Checkout Session, run twice.
- Not checked: a real Auth trigger, a refund, and live mode.
