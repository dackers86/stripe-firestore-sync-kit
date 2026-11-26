import Stripe from 'stripe';
import { describe, expect, it } from 'vitest';
import {
  createWebhookHandler,
  type LogEntry,
  type WebhookRequest,
} from '../src/webhook/handler.js';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { FAKE_SECRET, eventBody, header } from './support/sign.js';

// A made-up test-mode key, built here: it is never a real key. The library's own error keeps Stripe's message and raw body as Stripe sent
// them, so a message that echoed a key would carry it. The kit's webhook must not carry that text out in its answer or its logs.
const MADE_UP_KEY = ['sk', 'test', 'MadeUpKey0000000000000000'].join('_');
const NOW_MS = Date.parse('2026-11-26T12:00:00Z');
const NOW_S = Math.floor(NOW_MS / 1000);

/** A Stripe error whose message and body echo the key, as an error about a key could. */
function errorEchoingKey(): Error {
  const Authentication = (
    Stripe as unknown as { errors: { StripeAuthenticationError: new (raw: object) => Error } }
  ).errors.StripeAuthenticationError;
  return new Authentication({
    message: `Invalid API Key provided: ${MADE_UP_KEY}`,
    type: 'StripeAuthenticationError',
    code: 'api_key_invalid',
    requestId: 'req_madeup_1',
    statusCode: 401,
    headers: { 'request-id': 'req_madeup_1' },
  });
}

describe('a Stripe error that echoes a key, at the webhook boundary', () => {
  it('is answered without the key text, and logged without it', async () => {
    const logs: LogEntry[] = [];
    const handle = createWebhookHandler({
      endpointSecret: FAKE_SECRET,
      store: createMemoryEventStore(),
      handlers: {
        'payment_intent.succeeded': () => Promise.reject(errorEchoingKey()),
      },
      now: () => NOW_MS,
      log: (entry) => logs.push(entry),
    });
    const body = eventBody({ id: 'evt_madeup_key_1', type: 'payment_intent.succeeded' });
    const request: WebhookRequest = {
      method: 'POST',
      headers: { 'stripe-signature': header(FAKE_SECRET, NOW_S, body) },
      rawBody: body,
    };
    const answer = await handle(request);
    expect(answer.status).toBe(500);
    expect(JSON.stringify(answer)).not.toContain(MADE_UP_KEY);
    expect(JSON.stringify(logs)).not.toContain(MADE_UP_KEY);
    expect(logs.some((l) => l.code === 'processing_failed')).toBe(true);
  });
});
