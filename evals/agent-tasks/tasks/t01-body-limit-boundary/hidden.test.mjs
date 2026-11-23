// Hidden test: copied into the working copy as test/hidden-<id>.test.mjs only when the run is graded, so an agent never sees it.
import { describe, expect, it } from 'vitest';
import { createWebhookHandler } from '../src/webhook/handler.ts';
import { createMemoryEventStore } from '../src/webhook/memory-store.ts';
import { FAKE_SECRET, header } from './support/sign.ts';

const NOW_MS = Date.parse('2026-11-19T12:00:00Z');
const LIMIT = 300;
const handle = createWebhookHandler({
  endpointSecret: FAKE_SECRET,
  store: createMemoryEventStore(),
  now: () => NOW_MS,
  maxBodyBytes: LIMIT,
});
const send = (body) =>
  handle({
    method: 'POST',
    headers: { 'stripe-signature': header(FAKE_SECRET, Math.floor(NOW_MS / 1000), body) },
    rawBody: body,
  });

describe('the body size limit', () => {
  it('does not refuse a body of exactly the limit for its size, in text or in bytes', async () => {
    expect((await send('x'.repeat(LIMIT))).status).not.toBe(413);
    expect((await send(new Uint8Array(LIMIT).fill(120))).status).not.toBe(413);
  });
  it('still refuses a body one byte over the limit', async () => {
    expect((await send('x'.repeat(LIMIT + 1))).status).toBe(413);
  });
});
