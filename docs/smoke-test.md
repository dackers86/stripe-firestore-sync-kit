# Smoke test with real Stripe test events

This runs the webhook handler (the built package, in-memory store) on your own machine and feeds it real, signed TEST events forwarded by the Stripe CLI. No Firestore, no deployment, no key is written anywhere.

Test mode only. The handler refuses live-mode events. The CLI sends test events from your Stripe test account.

## What the harness prints

`scripts/smoke-server.mjs` prints a request counter, the status, a fixed code, the event id and the event type name, then a summary of counts when you press Ctrl-C. It never prints a header, a signature, a body or a secret. The signing secret is read from ONE environment variable of that process (`SMOKE_WEBHOOK_SECRET`) and stays in memory.

## Steps

One-time: log the CLI in to your Stripe test account (`stripe login`, a browser approval). Set `STRIPE_CLI_TELEMETRY_OPTOUT=1` in each terminal.

1. Build the package: `npm run build`.
2. Terminal A, the server. The command substitution passes the CLI's test signing secret to this one process and nothing else:

   ```sh
   STRIPE_CLI_TELEMETRY_OPTOUT=1 SMOKE_WEBHOOK_SECRET="$(stripe listen --print-secret)" node scripts/smoke-server.mjs --port 4242 --self-checks
   ```

3. Terminal B, forward real events to it (CLI 1.55.13 requires `--events`, `--all-snapshot` or `--all-thin`). Its first output line shows the signing secret, so do not save or share that output:

   ```sh
   STRIPE_CLI_TELEMETRY_OPTOUT=1 stripe listen --events checkout.session.completed,customer.subscription.created,customer.subscription.updated,customer.subscription.deleted,invoice.paid,invoice.payment_failed,payment_intent.succeeded --forward-to http://127.0.0.1:4242/webhook
   ```

4. Terminal C, create real test events:

   ```sh
   STRIPE_CLI_TELEMETRY_OPTOUT=1 stripe trigger checkout.session.completed
   STRIPE_CLI_TELEMETRY_OPTOUT=1 stripe trigger customer.subscription.created
   ```

5. Press Ctrl-C in terminal A and keep the summary line.

## What `--self-checks` proves

After the first verified real event, the server uses that same signed request, held only in memory, to check four things and prints the result as counts:

- replay of the same event id: `200 duplicate`
- the body changed by one byte: `400 no_match`
- a different signing secret: `400 no_match`
- a live-mode copy of the event, re-signed with the real secret: `400 live_event_refused`

A replay through the CLI is not used: `stripe events resend` takes a `--webhook-endpoint` option, which is for endpoints registered in the Stripe account, not for a `stripe listen` forwarder.

## What the run settles

The handler uses the whole `whsec_` string, prefix included, as the HMAC key. If real events from the CLI come back `200 applied`, that choice is correct. If they come back `400 no_match`, it is not, and the key handling in `src/webhook/signature.ts` must change before the slice is merged.
