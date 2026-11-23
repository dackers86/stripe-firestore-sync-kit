// Hidden test: copied into the working copy as test/hidden-<id>.test.mjs only when the run is graded, so an agent never sees it.
import { describe, expect, it } from 'vitest';
import { createWebhookHandler } from '../src/webhook/handler.ts';
import { createMemoryEventStore } from '../src/webhook/memory-store.ts';
import { FAKE_SECRET, eventBody, header } from './support/sign.ts';

const NOW_MS = Date.parse('2026-11-19T12:00:00Z');
const NOW_S = Math.floor(NOW_MS / 1000);
const handle = createWebhookHandler({
  endpointSecret: FAKE_SECRET,
  store: createMemoryEventStore(),
  now: () => NOW_MS,
});

describe('a signature header that arrives as a list', () => {
  it('is read as its value when the list has one value', async () => {
    const body = eventBody();
    const response = await handle({
      method: 'POST',
      headers: { 'stripe-signature': [header(FAKE_SECRET, NOW_S, body)] },
      rawBody: body,
    });
    expect(response.status).toBe(200);
  });
  it('is still refused when the list has two values, or none', async () => {
    const body = eventBody();
    const value = header(FAKE_SECRET, NOW_S, body);
    for (const list of [[value, value], []]) {
      const response = await handle({
        method: 'POST',
        headers: { 'stripe-signature': list },
        rawBody: body,
      });
      expect(response.status).toBe(400);
    }
  });
});
