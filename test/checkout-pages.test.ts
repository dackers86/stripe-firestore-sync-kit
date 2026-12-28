import { describe, expect, it, vi } from 'vitest';
import { createCheckoutSession } from '../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createStripeClient } from '../src/checkout/stripe-client.js';

/** What the stand-in for the Stripe API holds and was asked. The real library pages through it; nothing leaves this process. */
const api = vi.hoisted(() => ({
  sessions: [] as Record<string, unknown>[],
  subscriptions: [] as Record<string, unknown>[],
  /** When set, this list never ends. */
  endless: undefined as string | undefined,
  requests: [] as { method: string; path: string; query: URLSearchParams; body: URLSearchParams }[],
}));

vi.mock('stripe', async (original) => {
  const real = (await original<{ default: typeof import('stripe').default }>()).default;
  const answer = (url: string | URL, init?: RequestInit): Promise<Response> => {
    const { pathname, searchParams } = new URL(url);
    const method = init?.method ?? 'GET';
    const body = new URLSearchParams(typeof init?.body === 'string' ? init.body : '');
    api.requests.push({ method, path: pathname, query: searchParams, body });
    const json = (value: unknown) =>
      Promise.resolve(
        new Response(JSON.stringify(value), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    if (method === 'POST') {
      const made = {
        id: 'cs_test_made',
        object: 'checkout.session',
        status: 'open',
        url: 'https://checkout.stripe.com/c/pay/cs_test_made',
        livemode: false,
        created: Math.floor(Date.now() / 1000),
        metadata: Object.fromEntries(
          [...body].flatMap(([name, value]) => {
            const key = /^metadata\[(\w+)\]$/.exec(name)?.[1];
            return key === undefined ? [] : [[key, value]];
          }),
        ),
        subscription: null,
      };
      api.sessions.unshift(made);
      return json(made);
    }
    const name = pathname === '/v1/subscriptions' ? 'subscriptions' : 'sessions';
    const all = api[name];
    const after = searchParams.get('starting_after');
    const from = after === null ? 0 : Number(/_(\d+)$/.exec(after)?.[1] ?? -1) + 1;
    const limit = Number(searchParams.get('limit'));
    if (api.endless === name) {
      const data = Array.from({ length: limit }, (_unused, i) => ({
        id: `x_${String(from + i)}`,
        status: 'expired',
        metadata: {},
      }));
      return json({ object: 'list', data, has_more: true, url: pathname });
    }
    const start = after === null ? 0 : all.findIndex((item) => item['id'] === after) + 1;
    return json({
      object: 'list',
      data: all.slice(start, start + limit),
      has_more: start + limit < all.length,
      url: pathname,
    });
  };
  return {
    default: class extends real {
      constructor(key: string, config: object) {
        super(key, {
          ...config,
          maxNetworkRetries: 0,
          httpClient: real.createFetchHttpClient(answer as typeof fetch),
        });
      }
    },
  };
});

// A key-shaped value built at run time so that no file contains one.
const TEST_KEY = 'sk_' + 'test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';
const PRICE = 'price_sub1';
const UID = 'user_1';

async function setup() {
  api.sessions.length = 0;
  api.subscriptions.length = 0;
  api.requests.length = 0;
  api.endless = undefined;
  const store = createMemoryCustomerStore();
  await store.putIfAbsent(UID, 'cus_fake1');
  const checkout = createCheckoutSession({
    stripe: createStripeClient(TEST_KEY),
    store,
    prices: { [PRICE]: 'subscription' },
    successUrls: ['https://app.example/ok'],
    cancelUrls: ['https://app.example/no'],
    sleep: () => Promise.resolve(),
  });
  return () => checkout({ uid: UID, priceId: PRICE });
}

const others = (kind: string, count: number): Record<string, unknown>[] =>
  Array.from({ length: count }, (_unused, i) => ({
    id: `${kind}_other_${String(i)}`,
    status: kind === 'sub' ? 'canceled' : 'expired',
    metadata: {},
    subscription: null,
  }));

const writes = () => api.requests.filter((request) => request.method === 'POST');
const pagesOf = (path: string) =>
  api.requests.filter((r) => r.method === 'GET' && r.path === path).length;

describe('checkout reads past the first page of Stripe', () => {
  it('finds the matching open session on a later page and hands it out', async () => {
    const buy = await setup();
    const first = await buy();
    const [mine] = api.sessions;
    if (mine === undefined) throw new Error('nothing was made');
    api.sessions.splice(0, api.sessions.length, ...others('cs', 250), mine);
    api.requests.length = 0;
    expect(await buy()).toEqual(first);
    expect(pagesOf('/v1/checkout/sessions')).toBe(3);
    expect(api.requests.at(-1)?.query.get('starting_after') ?? '').not.toBe('');
    expect(writes()).toEqual([]);
  });

  it('finds a completed session and its processing subscription on later pages, and refuses', async () => {
    const buy = await setup();
    await buy();
    const [mine] = api.sessions;
    if (mine === undefined) throw new Error('nothing was made');
    api.sessions.splice(0, api.sessions.length, ...others('cs', 150), {
      ...mine,
      status: 'complete',
      url: null,
      subscription: 'sub_late',
    });
    api.subscriptions.push(...others('sub', 130), { id: 'sub_late', status: 'incomplete' });
    api.requests.length = 0;
    expect(await buy()).toEqual({ ok: false, code: 'already_subscribed', status: 'incomplete' });
    expect(pagesOf('/v1/checkout/sessions')).toBe(2);
    expect(pagesOf('/v1/subscriptions')).toBe(2);
    expect(writes()).toEqual([]);
  });

  it.each(['sessions', 'subscriptions'])(
    'fails closed when the %s reach the cap: nothing is made or expired',
    async (list) => {
      const buy = await setup();
      api.endless = list;
      expect(await buy()).toEqual({ ok: false, code: 'upstream_error' });
      const path = list === 'sessions' ? '/v1/checkout/sessions' : '/v1/subscriptions';
      expect(pagesOf(path)).toBe(100);
      expect(writes()).toEqual([]);
    },
    60_000,
  );
});
