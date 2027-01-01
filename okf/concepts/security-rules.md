---
type: Reference
title: Security rules
description: Which Firestore rules the kit ships, what they allow, how they are checked on the emulator, how to deploy them, and what is not verified.
status: draft
generated: { by: process:documentation, at: "2026-11-19T23:00:00Z" }
stale_after: "2027-02-19T00:00:00Z"
sources:
  - id: rules-structure
    resource: https://firebase.google.com/docs/firestore/security/rules-structure
    title: Structuring Cloud Firestore Security Rules (Firebase documentation)
  - id: rules-query
    resource: https://firebase.google.com/docs/firestore/security/rules-query
    title: Securely query data (Firebase documentation)
  - id: rules-test
    resource: https://firebase.google.com/docs/firestore/security/test-rules-emulator
    title: Test your Cloud Firestore Security Rules (Firebase documentation)
  - id: rules-start
    resource: https://firebase.google.com/docs/firestore/security/get-started
    title: Get started with Cloud Firestore Security Rules (Firebase documentation)
tags: [firestore, security]
---
# Security rules

The kit writes its collections from the server. The server client libraries bypass all Firestore security rules,[^rules-start] so the rules only govern clients, and they say what a client may do: read its own documents and never write.

## What `firestore.rules` allows

| Collection | A signed-in client may | Owner field |
| --- | --- | --- |
| `stripePayments` | read a document whose `firebaseUid` is its own user id | `firebaseUid` |
| `stripeInvoices` | read a document whose `firebaseUid` is its own user id | `firebaseUid` |
| `stripeSubscriptions` | read a document whose `uid` is its own user id | `uid` |
| `stripeCustomerRecords` | read a document whose `firebaseUid` is its own user id | `firebaseUid` |
| `stripeEvents` | nothing | none |
| `stripeCustomers` | nothing: the mapping from a user to a Stripe customer is for the server only | none |
| `stripeTrials` | nothing | none |
| `stripeBackfillState` | nothing | none |
| `stripeUnlinkedSubscriptions` | nothing | none |
| `stripeErasedUsers` | nothing | none |
| any other collection | nothing | none |

Every client write, create, update and delete, is refused in every collection. The rules use the default collection names; a kit configured with other names needs the rules edited to match.

Rules are not filters: a query that could return a document the client may not read fails as a whole.[^rules-query] A client lists its own documents with a query that filters on the owner field, for example `where('firebaseUid', '==', uid)`. A single document is read by id and checked against that document.

## Deploying

The file ships in the package. Reference it from `firebase.json` with `"firestore": { "rules": "firestore.rules" }` and deploy with `firebase deploy --only firestore`. For a project that already has rules, merge these entries into its file instead of referencing this one, and check for broad allows first: Firestore grants a request when any rule allows it, so a `{document=**}` allow in your file opens the collections the kit closes.[^rules-start] The emulator loads the rules named in `firebase.json`; without that field it treats the project as having open rules.[^rules-test]

## What was checked

On the Firestore emulator (`npm run test:emulator`): the owner reads a document in each of the four readable collections; another user, a signed-out client and every client write, create and delete are refused; a list query succeeds only when it filters on the owner field and returns only the owner's documents; the event records, the customer mapping and an unlisted collection are closed to a signed-in client (the owner of a mapping cannot read, list or change it); the trial records, the unlinked subscriptions and the erased-user marks are closed to signed-in and anonymous clients; the Admin SDK still reads and writes everything. The client calls go over the emulator's REST interface with an unsigned ID token that names the user. Changing a rule to allow a write, or to ignore the owner, makes these tests fail.

Not verified: a real Firestore project, the rules deployed there, or a client written with the Firebase client SDK (the documented test helpers were not used; the REST calls above stand in for them).

[^rules-start]: Get started with Cloud Firestore Security Rules (Firebase documentation, read 19 Nov 2026).
[^rules-query]: Securely query data (Firebase documentation, read 19 Nov 2026).
[^rules-test]: Test your Cloud Firestore Security Rules (Firebase documentation, read 19 Nov 2026).
