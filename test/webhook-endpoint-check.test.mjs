import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  compareEndpoint,
  expectedEvents,
  findEndpoint,
  readEventTable,
  readPinnedVersion,
  run,
} from '../scripts/check-webhook-endpoint.mjs';

// A made-up restricted key, built at run time: no key-shaped value is written in the repository.
const KEY = ['rk', 'test', 'abcdefghijklmnopqrstuvwx'].join('_');
const URL = 'https://europe-west1-demo.cloudfunctions.net/stripeWebhook';
const guide = readFileSync('docs/installation-guide.md', 'utf8');
const pinned = readPinnedVersion(readFileSync('src/checkout/stripe-client.ts', 'utf8'));
const table = readEventTable(guide);

function endpointFor(parts, overrides = {}) {
  return {
    id: 'we_test_1',
    url: URL,
    status: 'enabled',
    api_version: pinned,
    enabled_events: [...expectedEvents(table, parts).types],
    ...overrides,
  };
}

/** A fake of `fetch` that answers with the given pages of endpoints and records what was asked. */
function fakeFetch(pages, status = 200) {
  const calls = [];
  const fetcher = (url, init) => {
    calls.push({ url, init });
    const page = pages[calls.length - 1] ?? { data: [], has_more: false };
    return Promise.resolve({ ok: status === 200, status, json: () => Promise.resolve(page) });
  };
  return { fetcher, calls };
}

describe('the event table of the guide', () => {
  it('names each part with its event types', () => {
    expect(table.createPaymentHandlers).toContain('payment_intent.succeeded');
    expect(table.createInvoiceHandlers).toContain('invoice.paid');
    expect(table.createSessionHandlers).toEqual(['checkout.session.expired']);
    expect(Object.keys(table).length).toBeGreaterThanOrEqual(7);
  });

  it('reads the pinned version from the source', () => {
    expect(pinned).toMatch(/^\d{4}-\d{2}-\d{2}\.[a-z]+$/);
  });
});

describe('compareEndpoint', () => {
  const parts = ['createPaymentHandlers', 'createSessionHandlers'];
  const expected = { types: expectedEvents(table, parts).types, pinnedVersion: pinned };

  it('reports nothing for an endpoint that matches', () => {
    expect(compareEndpoint(endpointFor(parts), expected)).toEqual([]);
  });

  it('reports a missing event type, an extra one, another API version and a disabled endpoint', () => {
    const events = [...expected.types].filter((type) => type !== 'payment_intent.canceled');
    const found = compareEndpoint(
      endpointFor(parts, {
        enabled_events: [...events, 'invoice.paid'],
        api_version: '2020-01-01.old',
        status: 'disabled',
      }),
      expected,
    );
    expect(found).toEqual(
      expect.arrayContaining([
        'missing event type: payment_intent.canceled',
        'event type of no chosen part: invoice.paid',
        `the endpoint's API version is 2020-01-01.old, the kit pins ${pinned}`,
        'the endpoint is not enabled (status: disabled)',
      ]),
    );
  });

  it('reports an endpoint on the account default version and one that takes every event', () => {
    const found = compareEndpoint(
      endpointFor(parts, { api_version: null, enabled_events: ['*'] }),
      expected,
    );
    expect(found.join('\n')).toContain("account's default API version");
    expect(found.join('\n')).toContain('every event type (*)');
  });

  it('does not print text from Stripe that is not plain', () => {
    const found = compareEndpoint(
      endpointFor(parts, {
        status: 'x'.repeat(500),
        enabled_events: ['<script>alert(1)</script>'],
      }),
      expected,
    );
    expect(found.join('\n')).not.toContain('script');
    expect(found.join('\n')).not.toContain('xxxx');
  });
});

describe('findEndpoint', () => {
  it('asks with GET only, sends the key as a bearer token and finds the endpoint by url on a later page', async () => {
    const { fetcher, calls } = fakeFetch([
      { data: [{ id: 'we_a', url: 'https://other.example' }], has_more: true },
      { data: [endpointFor([])], has_more: false },
    ]);
    const result = await findEndpoint({ key: KEY, url: URL, fetcher });
    expect(result.endpoint?.id).toBe('we_test_1');
    expect(calls.map((call) => call.init.method)).toEqual(['GET', 'GET']);
    expect(calls[1].url).toContain('starting_after=we_a');
    expect(calls[0].init.headers.authorization).toBe(`Bearer ${KEY}`);
  });

  it('finds an endpoint by id', async () => {
    const { fetcher } = fakeFetch([{ data: [endpointFor([])], has_more: false }]);
    expect((await findEndpoint({ key: KEY, id: 'we_test_1', fetcher })).endpoint?.url).toBe(URL);
  });

  it('says so when no endpoint matches, when the key is refused and when Stripe cannot be reached', async () => {
    expect(
      (await findEndpoint({ key: KEY, url: URL, fetcher: fakeFetch([{ data: [] }]).fetcher }))
        .error,
    ).toContain('no endpoint');
    expect(
      (await findEndpoint({ key: KEY, url: URL, fetcher: fakeFetch([], 403).fetcher })).error,
    ).toContain('read access');
    const down = () => Promise.reject(new Error(`boom ${KEY}`));
    expect((await findEndpoint({ key: KEY, url: URL, fetcher: down })).error).toBe(
      'Stripe could not be reached',
    );
  });
});

describe('run', () => {
  const args = ['--parts', 'createPaymentHandlers,createSessionHandlers', '--url', URL];
  const parts = ['createPaymentHandlers', 'createSessionHandlers'];

  it('exits 0 for a matching endpoint', async () => {
    const { fetcher } = fakeFetch([{ data: [endpointFor(parts)], has_more: false }]);
    const result = await run(args, { STRIPE_WEBHOOK_CHECK_KEY: KEY }, fetcher);
    expect(result.code).toBe(0);
    expect(result.lines[0]).toMatch(/^ok endpoint/);
  });

  it('exits 1 and lists each mismatch', async () => {
    const { fetcher } = fakeFetch([
      { data: [endpointFor(parts, { enabled_events: [], status: 'disabled' })], has_more: false },
    ]);
    const result = await run(args, { STRIPE_WEBHOOK_CHECK_KEY: KEY }, fetcher);
    expect(result.code).toBe(1);
    expect(result.lines.length).toBeGreaterThan(2);
  });

  it('refuses a secret key, a live secret key and a missing key, and never prints a key', async () => {
    const secret = ['sk', 'test', 'abcdefghijklmnopqrstuvwx'].join('_');
    for (const value of [secret, undefined, 'rk_live_short']) {
      const { fetcher, calls } = fakeFetch([]);
      const result = await run(args, { STRIPE_WEBHOOK_CHECK_KEY: value }, fetcher);
      expect(result.code).toBe(2);
      expect(result.lines.join('\n')).not.toContain(secret);
      expect(calls).toHaveLength(0);
    }
  });

  it('exits 2 for a wrong use or an unknown part', async () => {
    expect((await run([], { STRIPE_WEBHOOK_CHECK_KEY: KEY })).code).toBe(2);
    expect(
      (await run(['--parts', 'createPaymentHandlers'], { STRIPE_WEBHOOK_CHECK_KEY: KEY })).code,
    ).toBe(2);
    const unknown = await run(['--parts', 'createNothing', '--url', URL], {
      STRIPE_WEBHOOK_CHECK_KEY: KEY,
    });
    expect(unknown.code).toBe(2);
    expect(unknown.lines[0]).toContain('createPaymentHandlers');
  });
});
