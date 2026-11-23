import { describe, expect, it } from 'vitest';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import {
  createWebhookHandler,
  defineWebhookConfig,
  type LogEntry,
  type WebhookConfig,
  type WebhookRequest,
} from '../src/webhook/handler.js';
import { STRIPE_API_VERSION } from '../src/checkout/stripe-client.js';
import type { EventStore } from '../src/webhook/store.js';
import { FAKE_SECRET, eventBody, header } from './support/sign.js';

const NOW_MS = Date.parse('2026-11-19T12:00:00Z');
const NOW_S = Math.floor(NOW_MS / 1000);

function setup(overrides: Partial<WebhookConfig> = {}) {
  const store = createMemoryEventStore();
  const logs: LogEntry[] = [];
  const handle = createWebhookHandler({
    endpointSecret: FAKE_SECRET,
    store,
    now: () => NOW_MS,
    log: (e) => logs.push(e),
    ...overrides,
  });
  return { store, logs, handle };
}

function request(
  body = eventBody(),
  overrides: Partial<WebhookRequest> = {},
  signedAt = NOW_S,
): WebhookRequest {
  return {
    method: 'POST',
    headers: { 'stripe-signature': header(FAKE_SECRET, signedAt, body) },
    rawBody: body,
    ...overrides,
  };
}

/** A secret-key-shaped fake, built at run time so no key-shaped literal sits in the repository for the secret scan to flag. */
function keyShaped(mode: string): string {
  return ['sk', mode, 'abcdefghijkl'].join('_');
}

describe('defineWebhookConfig', () => {
  const store = createMemoryEventStore();

  it('accepts a whsec_ secret and fills the defaults', () => {
    const config = defineWebhookConfig({ endpointSecret: FAKE_SECRET, store });
    expect(config.toleranceSeconds).toBe(300);
    expect(config.ttlDays).toBe(30);
  });

  it('refuses a secret that is not a webhook signing secret, without echoing it', () => {
    for (const bad of [
      '',
      keyShaped('test'),
      keyShaped('live'),
      'whsec_',
      'whsec_short',
      ` ${FAKE_SECRET}`,
      `${FAKE_SECRET}\n`,
    ]) {
      let message = '';
      try {
        defineWebhookConfig({ endpointSecret: bad, store });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message, JSON.stringify(bad)).toContain('endpointSecret');
      if (bad.length > 4) expect(message).not.toContain(bad.trim());
    }
  });

  it('refuses a tolerance of zero, a fraction, a negative or a very large value', () => {
    for (const bad of [0, -1, 1.5, 3601, Number.NaN]) {
      expect(
        () => defineWebhookConfig({ endpointSecret: FAKE_SECRET, store, toleranceSeconds: bad }),
        String(bad),
      ).toThrow('toleranceSeconds');
    }
    expect(
      defineWebhookConfig({ endpointSecret: FAKE_SECRET, store, toleranceSeconds: 60 })
        .toleranceSeconds,
    ).toBe(60);
  });

  it('refuses an unusable record lifetime or body limit and a store that cannot run once', () => {
    expect(() => defineWebhookConfig({ endpointSecret: FAKE_SECRET, store, ttlDays: 0 })).toThrow(
      'ttlDays',
    );
    expect(() => defineWebhookConfig({ endpointSecret: FAKE_SECRET, store, ttlDays: 366 })).toThrow(
      'ttlDays',
    );
    expect(() =>
      defineWebhookConfig({ endpointSecret: FAKE_SECRET, store, maxBodyBytes: 0 }),
    ).toThrow('maxBodyBytes');
    expect(() =>
      defineWebhookConfig({ endpointSecret: FAKE_SECRET, store: {} as unknown as EventStore }),
    ).toThrow('store');
  });
});

describe('the webhook handler: requests that must be refused', () => {
  it('answers 405 to anything but POST, before any other work', async () => {
    const { handle, store, logs } = setup();
    for (const method of ['GET', 'PUT', 'DELETE', 'OPTIONS']) {
      expect(await handle(request(eventBody(), { method })), method).toEqual({
        status: 405,
        body: { error: 'method_not_allowed' },
      });
    }
    expect(store.size()).toBe(0);
    expect(logs.every((l) => l.code === 'method_not_allowed')).toBe(true);
  });

  it('answers 400 for a missing, empty or malformed signature header and records nothing', async () => {
    const { handle, store } = setup();
    expect(await handle(request(eventBody(), { headers: {} }))).toEqual({
      status: 400,
      body: { error: 'missing_header' },
    });
    expect(await handle(request(eventBody(), { headers: { 'stripe-signature': '' } }))).toEqual({
      status: 400,
      body: { error: 'missing_header' },
    });
    expect(
      await handle(request(eventBody(), { headers: { 'stripe-signature': 'nonsense' } })),
    ).toEqual({ status: 400, body: { error: 'malformed_header' } });
    expect(
      await handle(request(eventBody(), { headers: { 'stripe-signature': ['a', 'b'] } })),
    ).toEqual({ status: 400, body: { error: 'malformed_header' } });
    expect(store.size()).toBe(0);
  });

  it('finds the header whatever its letter case', async () => {
    const { handle } = setup();
    const body = eventBody();
    const response = await handle({
      method: 'post',
      headers: { 'Stripe-Signature': header(FAKE_SECRET, NOW_S, body) },
      rawBody: body,
    });
    expect(response.status).toBe(200);
  });

  it('answers 400 for a bad signature, a wrong secret and a tampered body; nothing is recorded and no handler runs', async () => {
    let calls = 0;
    const { handle, store } = setup({
      handlers: {
        'customer.subscription.updated': () => {
          calls += 1;
          return Promise.resolve();
        },
      },
    });
    const good = request();
    expect(await handle({ ...good, rawBody: `${eventBody()} ` })).toEqual({
      status: 400,
      body: { error: 'no_match' },
    });
    expect(
      await handle({
        ...good,
        headers: { 'stripe-signature': header(`${FAKE_SECRET}x`, NOW_S, eventBody()) },
      }),
    ).toEqual({ status: 400, body: { error: 'no_match' } });
    expect(store.size()).toBe(0);
    expect(calls).toBe(0);
  });

  it('answers 400 for a genuine signature that is too old or too far ahead (a replay)', async () => {
    const { handle, store } = setup();
    expect(await handle(request(eventBody(), {}, NOW_S - 301))).toEqual({
      status: 400,
      body: { error: 'stale' },
    });
    expect(await handle(request(eventBody(), {}, NOW_S + 301))).toEqual({
      status: 400,
      body: { error: 'stale' },
    });
    expect((await handle(request(eventBody(), {}, NOW_S - 300))).status).toBe(200);
    expect(store.size()).toBe(1);
  });

  it('honours a shorter configured tolerance', async () => {
    const { handle } = setup({ toleranceSeconds: 60 });
    expect(await handle(request(eventBody(), {}, NOW_S - 61))).toEqual({
      status: 400,
      body: { error: 'stale' },
    });
  });

  it('answers 413 for a body over the limit before doing any signature work', async () => {
    const { handle, store } = setup({ maxBodyBytes: 200 });
    const big = eventBody({ padding: 'x'.repeat(500) });
    expect(await handle(request(big))).toEqual({ status: 413, body: { error: 'body_too_large' } });
    expect(store.size()).toBe(0);
  });

  it('answers 400 for a validly signed body that is not a usable event, and does not consume an event id', async () => {
    const { handle, store } = setup();
    const bodies: Record<string, string> = {
      'not json': 'this is not json',
      'a json array': '[1,2,3]',
      'a json string': '"evt_test_0001"',
      'no id': eventBody({ id: undefined }),
      'id with a slash': eventBody({ id: 'evt_a/b' }),
      'id not starting with evt_': eventBody({ id: 'cus_123' }),
      'id too long': eventBody({ id: `evt_${'a'.repeat(300)}` }),
      'no type': eventBody({ type: undefined }),
      'type with spaces': eventBody({ type: 'a b' }),
      'type not a string': eventBody({ type: 5 }),
      'no livemode': eventBody({ livemode: undefined }),
      'livemode as a string': eventBody({ livemode: 'false' }),
    };
    for (const [name, body] of Object.entries(bodies)) {
      const response = await handle(request(body));
      expect(response.status, name).toBe(400);
      expect(['invalid_body', 'invalid_event'], name).toContain(response.body['error']);
    }
    expect(store.size()).toBe(0);
    expect((await handle(request())).status).toBe(200); // the same event id is still free afterwards
  });

  it('answers 400 for bytes that are not valid UTF-8 even when signed', async () => {
    const { handle } = setup();
    const bytes = new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]);
    const signed = header(FAKE_SECRET, NOW_S, bytes); // genuinely signed bytes: only the UTF-8 check can refuse them
    expect(
      await handle({ method: 'POST', headers: { 'stripe-signature': signed }, rawBody: bytes }),
    ).toEqual({ status: 400, body: { error: 'invalid_body' } });
  });

  it('refuses a live-mode event with 400 even when the signature is valid, and records nothing', async () => {
    const { handle, store, logs } = setup();
    expect(await handle(request(eventBody({ livemode: true })))).toEqual({
      status: 400,
      body: { error: 'live_event_refused' },
    });
    expect(store.size()).toBe(0);
    expect(logs.map((l) => l.code)).toContain('live_event_refused');
  });
});

describe('the webhook handler: accepted events', () => {
  it('records an unknown event type as skipped and answers 200', async () => {
    const { handle, store } = setup();
    expect(await handle(request(eventBody({ type: 'some.future.event' })))).toEqual({
      status: 200,
      body: { received: true, outcome: 'skipped' },
    });
    expect(store.get('evt_test_0001')?.outcome).toBe('skipped');
    expect(store.size()).toBe(1);
  });

  it('writes the event record once, with the id, type, received time, outcome and expiry, and nothing from the body', async () => {
    const { handle, store } = setup();
    await handle(request());
    const record = store.get('evt_test_0001');
    expect(record).toEqual({
      id: 'evt_test_0001',
      type: 'customer.subscription.updated',
      receivedAt: '2026-11-19T12:00:00.000Z',
      expiresAt: '2026-12-19T12:00:00.000Z',
      outcome: 'skipped',
    });
    expect(Object.keys(record ?? {}).sort()).toEqual([
      'expiresAt',
      'id',
      'outcome',
      'receivedAt',
      'type',
    ]);
    expect(JSON.stringify(record)).not.toContain('sub_test_0001');
  });

  it('uses the configured record lifetime', async () => {
    const { handle, store } = setup({ ttlDays: 7 });
    await handle(request());
    expect(store.get('evt_test_0001')?.expiresAt).toBe('2026-11-26T12:00:00.000Z');
  });

  it('runs the registered handler once with the event and records the outcome as applied', async () => {
    const seen: unknown[] = [];
    const { handle, store } = setup({
      handlers: {
        'customer.subscription.updated': (event) => {
          seen.push(event);
          return Promise.resolve();
        },
      },
    });
    expect(await handle(request())).toEqual({
      status: 200,
      body: { received: true, outcome: 'applied' },
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      id: 'evt_test_0001',
      type: 'customer.subscription.updated',
      livemode: false,
    });
    expect(store.get('evt_test_0001')?.outcome).toBe('applied');
  });

  it('records the event as skipped, with the code in the log, when the handler says it skipped', async () => {
    const { handle, store, logs } = setup({
      handlers: {
        'customer.subscription.updated': () => Promise.resolve({ skipped: 'no_user_id' }),
      },
    });
    expect(await handle(request())).toEqual({
      status: 200,
      body: { received: true, outcome: 'skipped' },
    });
    expect(store.get('evt_test_0001')?.outcome).toBe('skipped');
    expect(logs.at(-1)).toEqual({
      code: 'skipped',
      reason: 'no_user_id',
      eventId: 'evt_test_0001',
      type: 'customer.subscription.updated',
    });
  });

  it('keeps the skip code on the skipped event record, and no code on an applied or unhandled one', async () => {
    const skipped = setup({
      handlers: {
        'customer.subscription.updated': () => Promise.resolve({ skipped: 'no_user_id' }),
      },
    });
    await skipped.handle(request());
    expect(skipped.store.get('evt_test_0001')).toMatchObject({
      outcome: 'skipped',
      skipCode: 'no_user_id',
    });
    const applied = setup({
      handlers: { 'customer.subscription.updated': () => Promise.resolve() },
    });
    await applied.handle(request());
    expect(applied.store.get('evt_test_0001')).not.toHaveProperty('skipCode');
    const unhandled = setup();
    await unhandled.handle(request());
    expect(unhandled.store.get('evt_test_0001')).toMatchObject({ outcome: 'skipped' });
    expect(unhandled.store.get('evt_test_0001')).not.toHaveProperty('skipCode');
  });

  it('stores a fixed code instead of a skip code that is not plain lower case with underscores, at most 40 long', async () => {
    for (const bad of ['Has Space', 'a'.repeat(41), 'with-dash', 'digits1', '']) {
      const { handle, store, logs } = setup({
        handlers: { 'customer.subscription.updated': () => Promise.resolve({ skipped: bad }) },
      });
      await handle(request());
      expect(store.get('evt_test_0001')?.skipCode).toBe('invalid_reason');
      expect(logs.at(-1)).toMatchObject({ reason: 'invalid_reason' });
    }
  });

  it('keeps a skipped event recorded once: a second delivery is a duplicate and runs nothing', async () => {
    let runs = 0;
    const { handle } = setup({
      handlers: {
        'customer.subscription.updated': () => {
          runs += 1;
          return Promise.resolve({ skipped: 'no_user_id' });
        },
      },
    });
    await handle(request());
    expect(await handle(request())).toMatchObject({ body: { duplicate: true } });
    expect(runs).toBe(1);
  });

  it('accepts a body sent as bytes', async () => {
    const { handle } = setup();
    const body = eventBody();
    const response = await handle({
      method: 'POST',
      headers: { 'stripe-signature': header(FAKE_SECRET, NOW_S, body) },
      rawBody: new TextEncoder().encode(body),
    });
    expect(response.status).toBe(200);
  });
});

describe('the webhook handler: duplicates and failures', () => {
  it('answers a repeated delivery with 200 and does no work a second time', async () => {
    let calls = 0;
    const { handle, store } = setup({
      handlers: {
        'customer.subscription.updated': () => {
          calls += 1;
          return Promise.resolve();
        },
      },
    });
    expect((await handle(request())).body).toEqual({ received: true, outcome: 'applied' });
    expect(await handle(request(eventBody(), {}, NOW_S + 5))).toEqual({
      status: 200,
      body: { received: true, duplicate: true },
    });
    expect(calls).toBe(1);
    expect(store.size()).toBe(1);
  });

  it('does the work once when the same event arrives several times at once', async () => {
    let calls = 0;
    const { handle, store } = setup({
      handlers: {
        'customer.subscription.updated': async () => {
          calls += 1;
          await Promise.resolve();
        },
      },
    });
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => handle(request())));
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(results.filter((r) => r.body['duplicate'] === true)).toHaveLength(4);
    expect(calls).toBe(1);
    expect(store.size()).toBe(1);
  });

  it('answers 500 and records nothing when the handler fails, so Stripe retries; the retry then succeeds', async () => {
    let fail = true;
    const { handle, store, logs } = setup({
      handlers: {
        'customer.subscription.updated': () =>
          fail ? Promise.reject(new Error('boom with secret detail')) : Promise.resolve(),
      },
    });
    expect(await handle(request())).toEqual({ status: 500, body: { error: 'processing_failed' } });
    expect(store.size()).toBe(0);
    expect(logs.at(-1)?.code).toBe('processing_failed');
    expect(JSON.stringify(logs)).not.toContain('boom');
    fail = false;
    expect(await handle(request(eventBody(), {}, NOW_S + 60))).toEqual({
      status: 200,
      body: { received: true, outcome: 'applied' },
    });
    expect(store.size()).toBe(1);
  });

  it('answers 500 when the store itself fails', async () => {
    const broken: EventStore = {
      runOnce: () => Promise.reject(new Error('store down')),
    };
    const { handle } = setup({ store: broken });
    expect(await handle(request())).toEqual({ status: 500, body: { error: 'processing_failed' } });
  });
});

describe('the webhook handler: what it never reveals', () => {
  it('puts only fixed codes, event ids and types in the log, never the secret, a signature or the body', async () => {
    const { handle, logs } = setup();
    const body = eventBody();
    const goodHeader = header(FAKE_SECRET, NOW_S, body);
    await handle(request(body));
    await handle(request(body));
    await handle({
      method: 'POST',
      headers: {
        'stripe-signature': goodHeader.replace(/v1=[0-9a-f]+/, `v1=${'0'.repeat(64)}`),
      },
      rawBody: body,
    });
    await handle(request(eventBody({ id: 'evt_other_9', livemode: true })));
    const text = JSON.stringify(logs);
    expect(text).not.toContain(FAKE_SECRET);
    expect(text).not.toContain(goodHeader.split('v1=')[1] ?? 'unreachable');
    expect(text).not.toContain('sub_test_0001');
    expect(text).not.toContain('active');
    expect(text).not.toContain('object');
    for (const entry of logs)
      expect(Object.keys(entry).every((k) => ['code', 'eventId', 'type'].includes(k))).toBe(true);
  });

  it('answers with fixed strings only: no response ever echoes request content', async () => {
    const { handle } = setup();
    const odd = eventBody({ id: 'evt_<script>', type: 'x'.repeat(400) });
    const response = await handle(request(odd));
    expect(JSON.stringify(response)).not.toContain('script');
    expect(
      Object.values(response.body).every(
        (v) => typeof v === 'boolean' || ['invalid_event', 'skipped', 'applied'].includes(v),
      ),
    ).toBe(true);
  });

  // The mutation tool rewrites the source files it tests, so this check of their text is skipped in a mutation run (`npm run test:mutation` sets the variable).
  it.skipIf(process.env['KIT_MUTATION_RUN'] === '1')(
    'runs without any network access or secret outside its config (source check)',
    async () => {
      const { readFileSync, readdirSync } = await import('node:fs');
      const dir = new URL('../src/webhook/', import.meta.url);
      for (const file of readdirSync(dir)) {
        const source = readFileSync(new URL(file, dir), 'utf8');
        expect(source, file).not.toMatch(/process\.env|\bfetch\(|node:https?|node:net|console\./);
      }
    },
  );
});

describe('the endpoint API version check', () => {
  const PINNED = STRIPE_API_VERSION;

  it('logs nothing about the version when the event carries the pinned version', async () => {
    const { handle, logs } = setup();
    const response = await handle(request(eventBody({ api_version: PINNED })));
    expect(response.status).toBe(200);
    expect(logs.map((l) => l.code)).toEqual(['skipped']);
  });

  it('logs a mismatch with both versions, still records the event and answers 200', async () => {
    const { handle, logs, store } = setup({
      handlers: { 'customer.subscription.updated': () => Promise.resolve() },
    });
    const response = await handle(request(eventBody({ api_version: '2019-02-19' })));
    expect(response).toEqual({ status: 200, body: { received: true, outcome: 'applied' } });
    expect(logs).toEqual([
      {
        code: 'api_version_mismatch',
        eventId: 'evt_test_0001',
        type: 'customer.subscription.updated',
        apiVersion: '2019-02-19',
        expectedApiVersion: PINNED,
      },
      { code: 'applied', eventId: 'evt_test_0001', type: 'customer.subscription.updated' },
    ]);
    expect(
      await store.runOnce(
        { id: 'evt_test_0001', type: 'x', receivedAt: '', expiresAt: '', outcome: 'applied' },
        () => Promise.resolve(),
      ),
    ).toBe(false);
  });

  it('logs a mismatch on a repeat delivery too, but runs the work once', async () => {
    const { handle, logs } = setup();
    await handle(request(eventBody({ api_version: '2019-02-19' })));
    await handle(request(eventBody({ api_version: '2019-02-19' })));
    expect(logs.filter((l) => l.code === 'api_version_mismatch')).toHaveLength(2);
    expect(logs.filter((l) => l.code === 'duplicate')).toHaveLength(1);
  });

  it('checks against the version in the config when one is set', async () => {
    const { handle, logs } = setup({ apiVersion: '2019-02-19' });
    await handle(request(eventBody({ api_version: '2019-02-19' })));
    expect(logs.map((l) => l.code)).toEqual(['skipped']);
  });

  it('does not log a version it cannot recognise, only the mismatch', async () => {
    const { handle, logs } = setup();
    await handle(request(eventBody({ api_version: 'x'.repeat(5000) + ' ' + keyShaped('test') })));
    expect(logs[0]).toEqual({
      code: 'api_version_mismatch',
      eventId: 'evt_test_0001',
      type: 'customer.subscription.updated',
      expectedApiVersion: PINNED,
    });
    expect(JSON.stringify(logs)).not.toContain(keyShaped('test'));
  });

  it('does not log a version that only starts or ends like one', async () => {
    const { handle, logs } = setup();
    await handle(request(eventBody({ api_version: `2019-02-19 ${keyShaped('test')}` })));
    await handle(
      request(eventBody({ id: 'evt_test_0002', api_version: `${keyShaped('test')} 2019-02-19` })),
    );
    expect(logs.filter((l) => l.code === 'api_version_mismatch')).toHaveLength(2);
    for (const entry of logs) expect(entry).not.toHaveProperty('apiVersion');
  });

  it('says nothing when the event has no api_version (nothing to compare)', async () => {
    const { handle, logs } = setup();
    await handle(request(eventBody()));
    await handle(request(eventBody({ id: 'evt_test_0002', api_version: null })));
    await handle(request(eventBody({ id: 'evt_test_0003', api_version: 7 })));
    expect(logs.filter((l) => l.code === 'api_version_mismatch')).toHaveLength(1); // the non-string, non-null value counts as a mismatch
  });

  it('refuses a config version that is not a Stripe version string', () => {
    const store = createMemoryEventStore();
    for (const bad of ['', 'latest', ' 2019-02-19', '2019-02-19\n']) {
      expect(() =>
        defineWebhookConfig({ endpointSecret: FAKE_SECRET, store, apiVersion: bad }),
      ).toThrow(TypeError);
    }
    expect(defineWebhookConfig({ endpointSecret: FAKE_SECRET, store }).apiVersion).toBe(PINNED);
  });
});
