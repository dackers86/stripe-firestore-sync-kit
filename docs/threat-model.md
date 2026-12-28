# Threat model

What the kit protects, who could attack it, what stops them and what stays possible. It covers the library (`src/`), the function kit (`src/kit/`), the security rules and the repository's own checks. A limit named here is accepted: closing it is up to the app, the owner of the Stripe account or the owner of the Firebase project.

## What is protected

- The Stripe secret or restricted keys and the webhook signing secrets.
- The money objects: customers, Checkout Sessions, payment intents and subscriptions.
- The records in Firestore, the custom claim and the stored entitlements.

## Who could attack, and what is trusted

| Caller                                      | Reaches                                                                           | Taken as given                                                     |
| ------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Anyone on the internet                      | the webhook address, and the display catalogue when its opt-in rules are deployed | nothing: a request counts only with a valid signature              |
| A signed-in user                            | the checkout, portal and payment sheet functions, and Firestore through the rules | the user id of the verified sign-in, never one from the request    |
| A holder of an old sign-in token            | the same functions until the token expires                                        | refused when the erased-user store is given                        |
| The app's own server code and Auth triggers | backfill, erasure, queue worker                                                   | trusted: these are not to be exposed to users                      |
| Whoever can write in the Stripe account     | metadata that names the user of a customer or a payment                           | trusted: it decides which user a record belongs to                 |
| Whoever holds the project or the repository | secrets, rules, settings, workflows                                               | trusted: the kit does not defend against the owner or a maintainer |

## Threats, controls and limits

### Keys and logs

Controls: a key is read only from the value given to a client factory, which checks its shape before a client exists (`src/api-key.ts`); refusals name no value; functions answer fixed codes and drop the cause of a failure; webhook logs hold a code, the event id and type, the error class and a short error code; other logs hold fixed codes and the Stripe ids that the [operations page](operations.md) lists.

Limits: an error that the Stripe library raises in a function the app calls itself, such as the backfill or the catalogue sync, reaches the app's code as the library made it, with Stripe's message ([error handling](https://docs.stripe.com/error-handling)); keep it out of answers and logs. A restricted key narrows what a leak allows ([restricted keys](https://docs.stripe.com/keys/restricted-api-keys)); the access the kit needs is listed in [live-setup.md](live-setup.md) and has not been tried with a restricted key.

### Webhook forgery and replay

Controls: method and size are checked first, then the signature over the raw body with a constant-time comparison, then the age (300 seconds by default) ([webhook signatures](https://docs.stripe.com/webhooks#verify-events)); an event of the other mode is refused; each event id is recorded once, with its work; handlers take ids from the event (and the mode of a completed Checkout Session) and act on what they then read from Stripe.

Limits: the record of an event expires (30 days by default), after which a replay would be processed again, though it still has to pass the signature and age checks. One signing secret is accepted at a time. The queue worker trusts its job, so only the queue may be able to call it. Events of connected accounts are not supported. The public webhook address of the function kit has no cap on instances of its own, so a flood of unsigned requests is answered, and billed, up to the platform's limit.

### One user acting as another

Controls: the user id comes from the verified sign-in; the customer is read from a store that clients cannot read or write; return pages must equal an entry of an allowlist; prices come from an allowlist and quantities and amounts from the server; the portal never creates a customer.

Limits: every signed-in user may buy every allowed price. With a synced catalogue, every active price it lists can be bought, not only those of the allowlist. A trial is once per user and price, so new accounts get new trials, and a trial from the subscription sheet is `trialing`, which grants access by default, before a payment method is given.

### Security rules

Controls: a signed-in user reads only the payment, invoice, subscription and customer records that carry their user id, and writes none; the customer mapping, events, unlinked subscriptions, trials and erased-user marks are closed; everything else is denied (`firestore.rules`, the same file in the function kit).

Limits: rules add up, so a broader rule of the app opens the kit's collections too. A changed collection name needs a changed rule. The opt-in display catalogue is public by design.

### Paying twice

Controls: one customer per user through an idempotency key; one payable Checkout Session per user and subscription price; the payment sheet and Checkout do not leave both payable; payment intents and subscriptions use keys with a time window.

Limits: what Stripe's lists do not show yet, objects made outside the kit, two prices of one product, and a one-off item bought twice on purpose or by two Checkout calls. The [installation guide](installation-guide.md) names each.

### Test and live mixed up

Controls: the mode is read from the key; every answer and event must be of that mode; handlers of two modes cannot be wired together.

Limits: records do not say their mode, so test and live need separate Firebase projects. A client made by the app that states no mode counts as test.

### Many calls by one attacker

Controls in the function kit: `ENFORCE_APP_CHECK` makes the checkout and portal functions require App Check ([App Check for functions](https://firebase.google.com/docs/app-check/cloud-functions)), and `CALLABLE_MAX_INSTANCES` caps their instances (10 by default).

Limits: App Check is **off by default**; turn it on before going live. App Check is not a limit per user, and the kit limits no calls per user. A checkout for a subscription price reads the customer's sessions of the last 48 hours and its subscriptions to the price, in pages of 100, so a call costs more Stripe requests for a user with many recent sessions; many calls at once share the account's request limit with the webhook. Where sign-in is open or anonymous, one person can make many users, each with a customer in Stripe. Apps that use the library add their own limits.

### A deleted or erased user

Controls: erasure and the user-deleted handler cancel what can still bill before they remove anything, by default; the erased-user store refuses old tokens and late events ([user-erasure.md](user-erasure.md)).

Limits: those on that page. Also, the user-created handler clears the mark of the id it is given: an event for the creation that is delivered again after the user was erased, which can happen when retries are on, clears the mark and makes a customer.

### Dependencies, the package and the repository

Controls: the package's runtime dependencies are `firebase-admin`, `firebase-functions` and `stripe`; a lock file fixes the versions, and the shrinkwrap made from it at pack time pins the tree that an install resolves; the checks audit at the high level, check licences, scan tracked files for secret patterns, and install the packed file; no command of this repository sends the package names to a registry, and a test holds that.

Limits: advisories below the high level in development tools are recorded, not fixed. The secret scan of a pull request reads the tracked files; the history is scanned once a week (`npm run scan:history`), which reports a secret after it is in a commit and does not remove it. The workflows pin actions by commit, and the one that may open issues can be started by hand from any branch by a person with write access.

## What this does not cover

Live mode with real money, a deployed project under attack, the security of Stripe and Firebase themselves, and the app that uses the kit.
