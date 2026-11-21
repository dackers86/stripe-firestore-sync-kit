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
  - id: stripe-entitlements
    resource: https://docs.stripe.com/billing/entitlements
    title: Entitlements (Stripe documentation)
  - id: stripe-active-entitlement
    resource: https://docs.stripe.com/api/entitlements/active-entitlement/list
    title: List active entitlements (Stripe API reference)
  - id: stripe-event-types
    resource: https://docs.stripe.com/api/events/types
    title: Types of events (Stripe API reference)
tags: [subscriptions, entitlements, firebase-auth, firestore]
---
# Claims and entitlements

Both parts are optional and do nothing unless they are created and passed in. Neither is part of the webhook handler's defaults.

## A custom claim from subscription state

`createSubscriptionClaims({ auth })` returns a hook for the subscription sync's `afterWrite` option. After the sync has stored a subscription's state it sets one custom claim on the user: `true`, or a plan name when `plans` maps the subscription's price to one, while the subscription is entitled, and no claim when it is not. The `auth` is the `Auth` of `firebase-admin`; the package never imports `firebase-admin` itself.

| Option | Default | Meaning |
| --- | --- | --- |
| `claimName` | `subscription` | The one claim the hook owns. Lower case letters, digits and underscores, at most 32, not an OpenID Connect or Firebase reserved name. |
| `activeStatuses` | `active`, `trialing` | Stripe statuses that count as entitled. Every other status, such as `past_due` or `canceled`, clears the claim. |
| `plans` | none | Price id to plan name. |

- **Only stored states count.** The hook runs only when the sync stored the state, so an older event that the sync skipped, or an event for a cancelled subscription that a stale fetch contradicts, never changes a claim. See [Subscription sync](/concepts/subscription-sync.md).
- **Other claims are kept.** Firebase overwrites all of a user's claims on a write,[^firebase-claims] so the hook reads the current claims, changes only its own key and writes them all back. A user with no claims left gets `null`. The claims are read, changed and written back as a whole with no precondition, so a concurrent write by another hook or process, between the read and the write, can drop a claim. "Keeps the other claims" holds except under that race.
- **No write when nothing changes.** A repeat delivery, or a new event that leaves the claim as it is, makes no write.
- **The 1000 byte limit.** Firebase accepts at most 1000 bytes of custom claims.[^firebase-claims] If the result would be larger, nothing is written and the log line is `claims_too_large`.
- **A missing user** is logged as `user_not_found` and the event is applied. Any other failure from Auth makes the webhook answer 500, so Stripe delivers the event again and the hook runs again; it is safe to run twice.
- **One subscription per user** is assumed: the claim follows the subscription whose state was stored last.
- **When the client sees it.** Claims reach the client when its ID token is next refreshed, at sign-in or when an older token expires, or at once if the client forces a refresh.[^firebase-claims]

## Entitlements

`createEntitlementHandlers({ stripe, entitlements })` handles `entitlements.active_entitlement_summary.updated`, which Stripe sends when a customer's entitlements change.[^stripe-entitlements][^stripe-event-types] The event carries the customer's summary, but at most ten entitlements, and the guide recommends persisting entitlements and listing them again to reconcile.[^stripe-entitlements] The handler therefore treats the event as a notice only: it fetches the customer, which gives the Firebase user id the checkout function wrote into its metadata, and lists the customer's active entitlements, a hundred at a time up to 200.[^stripe-active-entitlement]

It stores one document per user under `stripeEntitlements/{uid}`: `customerId`, `features` (the lookup keys, sorted, without duplicates and only plain keys), `truncated` (true when the customer has more than 200) and `observedAt`. A revoked entitlement is simply missing from the next list, down to an empty list. The write merges, replaces the list whole, and never replaces newer state with an older fetch. A repeat delivery is answered by the event record and does no work.

An event is recorded as skipped, and nothing is written, for a customer with no user id (`no_user_id`), a deleted customer (`customer_deleted`), a live-mode object (`live_object`), an object that is not the customer named (`object_mismatch`) and a body with no customer id (`no_customer_id`). If a fetch or the write fails, nothing is recorded and the answer is 500.

The entitlements are stored; they do not set a claim. A claim from entitlements is not built.

## What the tests cover

With a fake Firebase Auth, a fake Stripe client and a fake Firestore, and, for the entitlement store, on the Firestore emulator. Checked: a paid subscription sets the claim, a cancelled one clears it, a trial counts, other claims are kept, the 1000 byte limit, a repeat, an out of order delivery, a failing Auth call followed by a retry, and the same for entitlements. Not verified: the Firebase Auth emulator, a real Firebase project, and a live Stripe account. The Stripe page that describes the entitlement summary object does not exist at the address tried, so the summary's fields come from the example in the guide.

[^firebase-claims]: Control access with custom claims (Firebase documentation, read 20 Nov 2026).
[^stripe-entitlements]: Entitlements (Stripe documentation, read 20 Nov 2026).
[^stripe-active-entitlement]: List active entitlements (Stripe API reference, read 20 Nov 2026).
[^stripe-event-types]: Types of events (Stripe API reference, read 20 Nov 2026).
