---
type: Reference
title: Customer portal session
description: How the portal function turns a signed-in user into a Stripe billing portal url, what it refuses, the Dashboard step that must come first, and what is not proven yet.
status: draft
generated: { by: process:documentation, at: "2026-11-20T21:00:00Z" }
stale_after: "2027-02-20T00:00:00Z"
sources:
  - id: stripe-portal-sessions
    resource: https://docs.stripe.com/api/customer_portal/sessions/create
    title: Create a portal session (Stripe API reference)
  - id: stripe-portal-integrate
    resource: https://docs.stripe.com/customer-management/integrate-customer-portal
    title: Integrate the customer portal with the API (Stripe documentation)
  - id: stripe-portal-object
    resource: https://docs.stripe.com/api/customer_portal/sessions/object
    title: The Customer Portal Session object (Stripe API reference)
tags: [portal, security]
---
# Customer portal session

`createPortalSession` is a plain function: it takes the signed-in user's id and an optional return url and returns a result. It does not depend on Firebase. The function kit wraps it in a callable function, and the checkout example does too (`openPortal`). The Stripe client it needs is `createPortalStripeClient`, which takes a secret or restricted key of test or live mode and refuses anything else before a client exists.

## Set up the portal first

What Stripe's pages say (read 26 Nov 2026):

* Choose in the Dashboard what customers may do before you integrate the portal, and configure it separately for sandboxes (test mode) and live mode.[^stripe-portal-integrate]
* The Dashboard supports creating and updating the default configuration; other configurations are managed through the API.[^stripe-portal-integrate]
* A session made without a `configuration` uses the default configuration.[^stripe-portal-sessions]
* The integration guide says a session needs a return url unless the Dashboard configuration sets a default one, so the function always sends one.[^stripe-portal-integrate]

None of the pages read says that a session is refused when no configuration has been saved, or that Stripe creates a default configuration by itself, in either mode. Not verified: one report from a test-mode run of this project says a session was created while no configuration had been listed before. It has not been repeated, it says nothing about live mode, and it is not documented behaviour, so do not rely on it. Set up the configuration for each mode before use: it decides what your customers can do. To use a configuration other than the default, pass its id (`bpc_...`) as `configuration` in the function's config. It is read from the config only, never from a request.

The session url is short-lived.[^stripe-portal-object] Stripe's pages give no exact time; this kit assumes it can expire within about 5 minutes, so send the user to it at once and create a new session each time. Do not store or log it.

## What one call does

1. The user id must be present (1 to 128 characters, no control characters, no `/`, not `.`, `..` or `__name__`: the one rule of `src/user-id.ts`; ids such as `auth0|123` are fine). In a callable function it comes from the platform's verified auth context, never from the request data.
2. The return url, when the caller sends one, must be a string and an exact entry of the `returnUrls` allowlist in the config (the first entry is the default). There is no prefix or pattern matching, so a lookalike host, a trailing slash or a query string is refused. This check comes before the store or Stripe is touched.
3. The function reads the Stripe customer mapped to that user id from the customer store. It only reads: it never creates a customer. A user with no mapped customer is refused with `no_customer`.
4. It creates a billing portal session for that customer with the return url (and the configuration id when one is set) and returns `{ ok: true, url }` and nothing else. The url must be an https url, and a session that is not in the mode of the key is refused.

The customer always comes from the store, keyed by the verified user id. A customer id in the request is ignored.

## Answers

| Situation | Code |
|---|---|
| No usable user id | `unauthenticated` |
| Return url is not a string | `invalid_request` |
| Return url not on the allowlist | `url_not_allowed` |
| The user has no Stripe customer | `no_customer` |
| The `erased` store, when given, marks the user as erased | `user_erased` |
| Stripe unavailable or a fault that waiting can pass, the store failed, or the url is missing or not https | `upstream_error` |
| Stripe refused the request itself (a 400, 401 or 403 answer), so a retry cannot fix it | `upstream_rejected` |
| Test-mode key, answer not test mode | `live_mode_refused` |
| Live-mode key, answer not live mode | `mode_mismatch` |

A refusal carries the code and nothing else. Log lines carry a fixed code, never a user id, customer, url or error message. A line for a Stripe fault adds the error type and code as fixed tokens (`errorClass`, `errorCode`); a class that is not a plain name is logged as `unknown` and a code that is not a short token is left out.

## What was tested

The tests use a fake Stripe client and the in-memory customer store, and no request is made to Stripe's API: an authenticated call returns a url for the caller's own customer, an unauthenticated call is refused, a return url that is not on the allowlist is refused before anything else is touched, a user with no customer is refused and nothing is created, and answers of the other mode and non-https answers are refused. The key check is tested with run-time built keys.

A call against Stripe's test API is in the integration suite (`test/integration/portal.test.ts`), which runs only when its test key is set. Not verified: the Dashboard configuration step itself, and a deployed callable function that wraps this one.

[^stripe-portal-sessions]: Create a portal session (Stripe API reference, read 26 Nov 2026).
[^stripe-portal-integrate]: Integrate the customer portal with the API (Stripe documentation, read 26 Nov 2026).
[^stripe-portal-object]: The Customer Portal Session object (Stripe API reference, read 20 Nov 2026).
