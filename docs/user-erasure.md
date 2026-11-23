# Erasing a user's payment data

The erasure function (`createUserErasure`) removes the Firestore records the kit keeps for one user, clears the kit's custom claim, and can optionally delete the user's Stripe customer. It is for apps that must honour deletion requests. It is optional and off until you wire it in.

When a user is deleted, `createCustomerOnUserDeleted` removes only the customer mapping. Use the erasure function instead of it, or as well, when the other records must go too.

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

The user's customer ids are found before anything is removed, from the mapping, the customer records, the subscriptions and the entitlement document. A malformed id is never used.

A customer id is acted on (its unlinked subscriptions are removed, and its Stripe customer is deleted when you ask for that) only when it is proven to belong to this user: it is the id the customer mapping holds for the user, or its customer record names this user in `firebaseUid`. An id found only through a subscription or the entitlement document, with no such proof (no record, a record that names another user or no user), is left alone and counted. The count is `skippedCustomers` in the result, in the log entry and on `ErasureIncompleteError`; it is a number, never an id. A non-zero count means that a record of this user pointed at a customer that nothing proves is theirs: look at it by hand. `stripeEvents` holds no user id (the kit keeps no event body) and is not touched. If you changed a collection name when you created a store, pass the same name in `collections`.

The kit's claim is cleared on the user (`subscription` by default, or the `claimName` you pass in `claims`). The user's other claims are kept. A user who no longer exists in Auth has nothing to clear.

## Set it up

```ts
import { createFirestoreCustomerStore, createUserErasure } from 'stripe-firestore-sync-kit';

const erase = createUserErasure({
  db, // the Firestore of firebase-admin
  store: createFirestoreCustomerStore(db),
  claims: { auth }, // optional: the Auth of firebase-admin
});

export const onUserDeleted = functions.auth
  .user()
  .onDelete((user) => erase({ data: { uid: user.uid } }));
```

Erasure checks the user id less strictly than the rest of the kit: any id of 1 to 128 characters without control characters is accepted, so records that were stored under an older, looser rule (for example an id with `+` or `/`) can still be erased. Those records are found by the `firebaseUid` or `uid` field they carry; the entitlement document, which is named by the id, is read only when the id can be a Firestore document id (no `/`, not `.`, `..` or `__name__`), because no such document can exist under another id.

The function reads only the user id from the event. It is never something a client may call: wire it to the Auth user-deleted trigger, or call it from your own trusted server code. Deleting many users at once with the Admin SDK does not fire the trigger, so call the function for those users yourself.

## Failures and retries

Every step runs even if another failed. If any step failed, the function rejects with `ErasureIncompleteError`, which names the failed steps (`discovery`, `stripeCustomer`, `unlinkedSubscriptions`, `customerRecords`, `subscriptions`, `payments`, `invoices`, `checkoutSessions`, `entitlements`, `trials`, `claims`) and nothing else. The mapping is kept until every step has worked, so the retry still finds the customer. A platform that retries a failed trigger, or a second call, finishes the job. A repeat run removes nothing and succeeds. The log holds fixed codes only (`erasure_done`, `erasure_incomplete`, `invalid_user`).

A webhook event that arrives after the erasure can write a payment, invoice, subscription or Checkout session record again. If that matters to you, run the function again after the user's last events have arrived; it is safe to repeat.

## Deleting the Stripe customer (off by default)

Set `deleteStripeCustomer: true` and pass `stripe: createErasureStripeClient(testModeKey)` to delete the user's Stripe customer as well. Read this first:

- Stripe's reference says deleting a customer "Permanently deletes a customer. It cannot be undone." and "Also immediately cancels any active subscriptions on the customer." It also says it removes the customer's saved card details and prevents further operations on the customer.
- Stripe's page says that deleted customers "can still be retrieved through the API in order to be able to track their history". It does not say what else Stripe keeps, for how long, or how to make a data deletion request, and nothing here claims that the data is gone from Stripe. Ask Stripe about your own legal duties.
- The client accepts a test-mode secret key only. A customer that Stripe no longer has counts as deleted, so a repeat is harmless.
- The kit's customer handler marks an existing customer record deleted when Stripe sends `customer.deleted`; the erasure has already removed that record, so no record is written.

## Checked

- Unit tests with a fake database and a fake Stripe client cover each collection, another user's data staying, more than one page of documents, the claim, the optional customer deletion, a failure followed by a retry, repeats, and that no log or error holds an id or a message.
- An emulator test fills every collection through the kit's own stores for two users, erases one, and checks that only that user's documents are gone.
- Not checked: Stripe itself (no test-mode run of the customer deletion) and a real Auth trigger.
