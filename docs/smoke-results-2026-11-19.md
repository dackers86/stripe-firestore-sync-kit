# Smoke results, 19 Nov 2026

Real signed Stripe TEST events, forwarded by the Stripe CLI 1.55.13 to the webhook handler (the built package, in-memory store) through `scripts/smoke-server.mjs`. Test mode: yes (a Stripe sandbox account). Counts and event type names only; no id, key, signature or body is recorded here.

## Result

| Check                                          | Result                                                                                                                    |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Real events received                           | 5                                                                                                                         |
| Signature verified                             | 5 of 5 (every one answered `200 applied`)                                                                                 |
| Event types seen                               | `checkout.session.completed` 1, `customer.subscription.created` 1, `invoice.paid` 1, `payment_intent.succeeded` 2         |
| Side-effect events                             | `invoice.paid` and the two `payment_intent.succeeded` came from the triggers' own setup, not from the commands themselves |
| Status counts                                  | 200: 5, 400: 0, others: 0                                                                                                 |
| Replay of an event id                          | `200 duplicate`                                                                                                           |
| Body changed by one byte                       | `400 no_match`                                                                                                            |
| A different signing secret                     | `400 no_match`                                                                                                            |
| Live-mode copy, re-signed with the real secret | `400 live_event_refused`                                                                                                  |

The last four rows come from the harness's `--self-checks`, which re-use the first verified real request held only in memory.

## The open point: the whole `whsec_` string as the HMAC key

It held. Real events signed by Stripe verified when the whole secret string, `whsec_` prefix included, was used as the key. No code change was needed. The concept page still says the handler was untested against real events; a follow-up commit updates it.

## What this does not prove

- Only two trigger commands were run, so only four of the seven handled event types occurred (`customer.subscription.updated`, `customer.subscription.deleted` and `invoice.payment_failed` did not).
- The store was in memory. The Firestore transaction behaviour was not exercised; it needs the Firestore emulator.
- Stripe's retries and reordering were not exercised.
- A live-mode event cannot come from the CLI; that case is covered by the self-check and the unit tests.
