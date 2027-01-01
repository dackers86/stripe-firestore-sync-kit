---
type: Reference
title: Claims and entitlements
description: How the kit can set a Firebase custom claim from subscription state and store a customer's Stripe entitlements, what each does when it is not configured, and what the tests cover.
status: draft
generated: { by: process:documentation, at: "2026-11-21T12:00:00Z" }
stale_after: "2027-02-20T00:00:00Z"
sources:
  - id: firebase-claims
    resource: https://firebase.google.com/docs/auth/admin/custom-claims
    title: Control access with custom claims (Firebase documentation)
  - id: stripe-sub-status
    resource: https://docs.stripe.com/api/subscriptions/object
    title: The Subscription object (Stripe API reference)
  - id: stripe-pause-payment
    resource: https://docs.stripe.com/billing/subscriptions/pause-payment
    title: Pause payment collection (Stripe documentation)
  - id: stripe-entitlements
    resource: https://docs.stripe.com/billing/entitlements
    title: Entitlements (Stripe documentation)
  - id: stripe-active-entitlement
    resource: https://docs.stripe.com/api/entitlements/active-entitlement/list
    title: List active entitlements (Stripe API reference)
  - id: stripe-event-types
    resource: https://docs.stripe.com/api/events/types
    title: Types of events (Stripe API reference)
  - id: stripe-ach-subscriptions
    resource: https://docs.stripe.com/billing/subscriptions/ach-debit
    title: ACH Direct Debit subscriptions (Stripe documentation)
tags: [subscriptions, entitlements, firebase-auth, firestore]
---
# Claims and entitlements

Both parts are optional and do nothing unless they are created and passed in. Neither is part of the webhook handler's defaults.

## A custom claim from subscription state

`createSubscriptionClaims({ auth, subscriptions })` returns a hook for the subscription sync's `afterWrite` option. After the sync has stored a subscription's state it works out one custom claim from all of the user's stored subscriptions and sets it: `true`, or a plan name when `plans` maps a price of an entitled subscription to one, while at least one of the user's subscriptions has an entitled status, and no claim when none has. The `auth` is the `Auth` of `firebase-admin`; the package never imports `firebase-admin` itself.

| Option | Default | Meaning |
| --- | --- | --- |
| `claimName` | `subscription` | The one claim the hook owns. Lower case letters, digits and underscores, at most 32, not an OpenID Connect or Firebase reserved name. |
| `activeStatuses` | `active`, `trialing` | Stripe statuses that count as entitled. Every other status, such as `past_due` or `canceled`, is not entitled. |
| `pausedCollection` | `entitled` | What a subscription with paused payment collection counts as: `entitled` (it keeps the claim, as before) or `not_entitled` (it does not count). |
| `plans` | none | Price id to plan name. |
| `subscriptions` | none | The subscription store that the sync writes to (`createFirestoreSubscriptionStore(db)` or `createMemorySubscriptionStore()`). Its `listForUser` is how the hook reads all of the user's subscriptions. |

- **Only stored states count.** The hook runs only when the sync stored the state, so an older event that the sync skipped, or an event for a cancelled subscription that a stale fetch contradicts, never changes a claim. See [Subscription sync](/concepts/subscription-sync.md).
- **Other claims are kept.** Firebase overwrites all of a user's claims on a write,[^firebase-claims] so the hook reads the current claims, changes only its own key and writes them all back. A user with no claims left gets `null`. The claims are read, changed and written back as a whole with no precondition, so a concurrent write by another hook or process, between the read and the write, can drop a claim. "Keeps the other claims" holds except under that race.
- **No write when nothing changes.** A repeat delivery, or a new event that leaves the claim as it is, makes no write.
- **The 1000 byte limit.** Firebase accepts at most 1000 bytes of custom claims.[^firebase-claims] If a claim to add or change would make the result larger, nothing is written, the log line is `claims_too_large` with `overByBytes` (the least to remove from the user's other claims; a refresh gives it in its result too) and the claim the user had, for example the old plan name, stays, so alert on that line. A write that only removes the claim is never refused for size, so an ended subscription does not keep its claim because of other large claims.
- **A missing user** is logged as `user_not_found` and the event is applied. Any other failure from Auth makes the webhook answer 500, so Stripe delivers the event again and the hook runs again; it is safe to run twice.
- **All of the user's subscriptions count.** After each stored write the hook reads the user's stored subscriptions (the documents whose `uid` is the user's: 100 are read first, and a user with more gets one read of up to 10,000) and the claim is set while any of them has an entitled status.[^stripe-sub-status] A failed first payment (`incomplete`, later `incomplete_expired`), a cancelled subscription or a subscription that has not been paid therefore never removes an entitlement that another subscription grants, and the result is the same in whatever order the events arrive. The plan name is that of the most recently created entitled subscription whose price is in `plans` (a tie on the creation time goes to the higher subscription id); when none of the entitled subscriptions has a plan the claim is `true`. A subscription stored before the kit kept the creation time counts as the oldest. After it writes the claim the hook works it out again, up to three times in all, so a subscription that another write stored in between is not missed; two writers that run at the same moment can still, rarely, leave the claim of the older read until the next event for the user. A user with more than 10,000 stored subscriptions is left unchanged and logged as `subscriptions_truncated`, and a read of the subscriptions that fails makes the webhook answer 500, so Stripe delivers the event again.
- **Paused payment collection.** When payment collection of a subscription is paused, Stripe leaves its status as it was, for example `active`, and the customer keeps access unless the application takes it away.[^stripe-pause-payment] By default the hook does the same and keeps the claim. With `pausedCollection: 'not_entitled'` a subscription whose collection is paused (any pause behaviour, with or without a resume time) does not count, so a user whose every entitled subscription is paused has no claim; another subscription of the user that is not paused still grants it. The claim returns when the sync stores the subscription with collection resumed. A custom subscription store tells the hook about a pause with `paused: true` on the subscriptions that `listForUser` returns; a store that leaves the field out is read as not paused, so the hook works as before.
- **A plan change moves the claim.** When a subscription moves from one price to another, the sync fetches it again, stores the new price ids, and the claim takes the new plan name (`true` when the new price has none). A repeat delivery of the event writes nothing, and a different event that reports the same state writes no claim.[^stripe-sub-status]
- **Existing subscribers and an old claim name.** The hook runs only when a subscription is written, so users that existed before it was added, or before a change of `claimName`, `plans`, `activeStatuses` or `pausedCollection`, keep their old claim until their next event. `createUserClaimsRefresh` (the same config, plus an optional `oldClaimName`) works out and sets the claim for one user id with the hook's steps and no subscription write, and removes the old claim in the same write. It answers `written`, `unchanged`, `user_not_found`, `claims_too_large` or `subscriptions_truncated`, plus `removedOldClaim`, and it throws on a failed read or write. There is no runner that lists the users: the operations page shows a loop over the users.
- **When the client sees it.** Claims reach the client when its ID token is next refreshed, at sign-in or when an older token expires, or at once if the client forces a refresh.[^firebase-claims]

**A bank debit.** With a bank debit such as ACH or SEPA, a subscription can become `active` while its first payment is still processing, so the claim is set before the money has arrived.[^stripe-ach-subscriptions] If the payment fails, the status changes to the one chosen in the account's automatic collection settings, the sync stores it and the claim follows. An app that must wait for the money checks the payment record as well.

## Entitlements

`createEntitlementHandlers({ stripe, entitlements })` handles `customer.deleted` (see below) and `entitlements.active_entitlement_summary.updated`, which Stripe sends when a customer's entitlements change.[^stripe-entitlements][^stripe-event-types] The event carries the customer's summary, but at most ten entitlements, and the guide recommends persisting entitlements and listing them again to reconcile.[^stripe-entitlements] The handler therefore treats the event as a notice only: it fetches the customer, which gives the Firebase user id the checkout function wrote into its metadata, and lists the customer's active entitlements, a hundred at a time up to 200.[^stripe-active-entitlement]

It stores one document per user under `stripeEntitlements/{uid}`: `customerId`, `features` (the lookup keys, sorted, without duplicates and only plain keys), `truncated` (true when the customer has more than 200), `observedAt` and `revision`. A revoked entitlement is simply missing from the next list, down to an empty list. The write merges and replaces the list whole. It is made only when the record still has the revision read before the list was fetched, else the handler fetches again, so a list fetched earlier never replaces a later one, whatever the clocks of the instances say. A repeat delivery is answered by the event record and does no work.

**A customer that moves to another user.** When a summary is applied for a customer that now names another user, the handler empties `features` in the records of the earlier users that still name the customer and sets `customerMoved` to true. It reads each record's `revision` before it asks Stripe and empties the record only if that revision is unchanged, and only if the customer still names the new user, so a record written in between is left alone until the next summary for the customer. The next write for a user sets `customerMoved` back to false. A custom store without the optional `holdersOf` and `release` methods keeps the earlier behaviour.

**A deleted customer.** On `customer.deleted`, and on a summary event whose customer turns out to be deleted, the handler empties `features` in every record that names the customer, which it finds by the stored `customerId` because a deleted customer carries no user id, and marks the record `customerDeleted`. No later write for that customer brings features back; a newer customer of the same user writes over the record and sets the mark to false. After it stores a list that is not empty, the handler reads the customer once more, so that a deletion that arrived while it was fetching is not lost. Join the handlers with `composeHandlers` when another part also handles `customer.deleted`. A custom store must provide `clearCustomer`, which empties every record of the customer or rejects. The Firestore store empties them 100 at a time, up to 10,000; with more it empties those and fails, so the event is not recorded and the rest need to be emptied by hand.

An event is recorded as skipped, and nothing is written, for a customer with no user id (`no_user_id`), a deleted customer that no record names (`customer_deleted`), a `customer.deleted` event whose customer Stripe does not report as deleted (`customer_not_deleted`), an object of another mode (`live_object` or `mode_mismatch`), an object that is not the customer named (`object_mismatch`) and a body with no customer id (`no_customer_id`). If a fetch or the write fails, nothing is recorded and the answer is 500.

The entitlements are stored; they do not set a claim. A claim from entitlements is not built.

## What the tests cover

With a fake Firebase Auth, a fake Stripe client and a fake Firestore, and, for the entitlement store, on the Firestore emulator. Checked: a paid subscription sets the claim, a cancelled one clears it, a trial counts, a paused collection keeps or removes the claim as configured, other claims are kept, the 1000 byte limit, a repeat, an out of order delivery, a failing Auth call followed by a retry, and the same for entitlements. Not verified: the Firebase Auth emulator, a real Firebase project, and a live Stripe account. The Stripe page that describes the entitlement summary object does not exist at the address tried, so the summary's fields come from the example in the guide.

[^firebase-claims]: Control access with custom claims (Firebase documentation, read 20 Nov 2026).
[^stripe-sub-status]: The Subscription object, status values (Stripe API reference, read 22 Nov 2026). The page gives `incomplete`, `incomplete_expired`, `trialing`, `active`, `past_due`, `canceled`, `unpaid` and `paused`, and says a first invoice that is not paid within 23 hours moves the subscription to `incomplete_expired`.
[^stripe-pause-payment]: Pause payment collection (Stripe documentation, read 27 Dec 2026). The page lists the behaviours `keep_as_draft`, `mark_uncollectible` and `void`, says that the subscription's status remains unchanged, and says that the customer retains access to the service during the pause.
[^stripe-ach-subscriptions]: ACH Direct Debit subscriptions (Stripe documentation, read 28 Dec 2026). The SEPA Direct Debit page has the same statement.
[^stripe-entitlements]: Entitlements (Stripe documentation, read 20 Nov 2026).
[^stripe-active-entitlement]: List active entitlements (Stripe API reference, read 20 Nov 2026).
[^stripe-event-types]: Types of events (Stripe API reference, read 20 Nov 2026).
