import { describe, expect, it } from 'vitest';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { createWebhookFunction } from '../src/webhook/function.js';
import { FAKE_SECRET, eventBody, header } from './support/sign.js';
import { fakeRequest, fakeResponse } from './support/fake-function.js';

const NOW_MS = Date.parse('2026-11-19T12:00:00Z');
const NOW_S = Math.floor(NOW_MS / 1000);

function setup(secret: string | (() => string) = FAKE_SECRET) {
  const store = createMemoryEventStore();
  const seen: string[] = [];
  const logs: string[] = [];
  const fn = createWebhookFunction({
    endpointSecret: secret,
    store,
    now: () => NOW_MS,
    log: (e) => logs.push(e.code),
    handlers: {
      'customer.subscription.updated': (event) => {
        seen.push(event.id);
        return Promise.resolve();
      },
    },
  });
  return { store, seen, logs, fn };
}
const signed = (body: string | Uint8Array) => ({
  'stripe-signature': header(FAKE_SECRET, NOW_S, body),
});

describe('createWebhookFunction', () => {
  it('passes the raw bytes to the handler: a body with odd spacing and non-ASCII text verifies and is handled', async () => {
    const { fn, seen, store } = setup();
    const body = eventBody().replace('{', '{ \n\t ');
    const raw = new TextEncoder().encode(`${body}\n`);
    const res = fakeResponse();
    await fn(fakeRequest({ headers: signed(raw), rawBody: raw }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ outcome: 'applied' });
    expect(seen).toEqual(['evt_test_0001']);
    expect(store.size()).toBe(1);
  });

  it('refuses a request with no raw body (a parsed body is never re-serialised) and does no work', async () => {
    const { fn, seen, store, logs } = setup();
    const parsed: unknown = JSON.parse(eventBody());
    const res = fakeResponse();
    await fn(fakeRequest({ headers: signed(eventBody()), body: parsed }), res);
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: 'missing_raw_body' });
    expect(seen).toEqual([]);
    expect(store.size()).toBe(0);
    expect(logs).toEqual(['missing_raw_body']);
  });

  it('answers a bad signature with 400 and a changed body with 400, and records nothing', async () => {
    const { fn, store } = setup();
    const body = eventBody();
    const bad = fakeResponse();
    await fn(fakeRequest({ headers: signed(body), rawBody: `${body} ` }), bad);
    expect(bad.statusCode).toBe(400);
    const none = fakeResponse();
    await fn(fakeRequest({ rawBody: body }), none);
    expect(none.statusCode).toBe(400);
    expect(store.size()).toBe(0);
  });

  it('reads the secret when a request arrives, not when the function is created', async () => {
    let reads = 0;
    const { fn } = setup(() => {
      reads += 1;
      return FAKE_SECRET;
    });
    expect(reads).toBe(0);
    const body = eventBody();
    await fn(fakeRequest({ headers: signed(body), rawBody: body }), fakeResponse());
    await fn(fakeRequest({ headers: signed(body), rawBody: body }), fakeResponse());
    expect(reads).toBe(2);
  });

  it('answers 500 misconfigured, without the secret, when the secret cannot be read or is not a signing secret', async () => {
    const body = eventBody();
    const secrets: (() => string)[] = [
      () => {
        throw new Error(`secret manager says ${FAKE_SECRET}`);
      },
      () => 'not-a-signing-secret',
    ];
    for (const secret of secrets) {
      const { fn, logs } = setup(secret);
      const res = fakeResponse();
      await fn(fakeRequest({ headers: signed(body), rawBody: body }), res);
      expect(res.statusCode).toBe(500);
      expect(res.body).toEqual({ error: 'misconfigured' });
      expect(JSON.stringify([res.body, logs])).not.toContain(FAKE_SECRET);
    }
  });

  it('answers a repeat delivery with 200 duplicate and a non-POST with 405', async () => {
    const { fn, seen } = setup();
    const body = eventBody();
    const first = fakeResponse();
    await fn(fakeRequest({ headers: signed(body), rawBody: body }), first);
    const repeat = fakeResponse();
    await fn(fakeRequest({ headers: signed(body), rawBody: body }), repeat);
    expect(repeat.statusCode).toBe(200);
    expect(repeat.body).toMatchObject({ duplicate: true });
    expect(seen).toHaveLength(1);
    const get = fakeResponse();
    await fn(fakeRequest({ method: 'GET', rawBody: '' }), get);
    expect(get.statusCode).toBe(405);
  });
});
