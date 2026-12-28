import { describe, expect, it } from 'vitest';
import { createMemorySubscriptionStore } from '../src/subscriptions/memory-store.js';
import {
  SUBSCRIPTION_EVENT_TYPES,
  SUBSCRIPTION_SESSION_EVENT,
  createSubscriptionHandlers,
  subscriptionIdOf,
  type SubscriptionSyncLog,
} from '../src/subscriptions/sync.js';
import type { SubscriptionSnapshot, SubscriptionSource } from '../src/subscriptions/types.js';
import { composeHandlers } from '../src/webhook/compose.js';
import { createWebhookHandler } from '../src/webhook/handler.js';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { FAKE_SECRET, eventBody, header } from './support/sign.js';

const NOW_MS = Date.parse('2026-12-28T12:00:00Z');
const NOW_S = Math.floor(NOW_MS / 1000);

const snapshot = (over: Partial<SubscriptionSnapshot> = {}): SubscriptionSnapshot => ({
  id: 'sub_test_0001',
  customerId: 'cus_test_1',
  uid: 'user_1',
  status: 'active',
  priceIds: ['price_test_1'],
  currentPeriodEnd: 1_800_000_000,
  cancelAtPeriodEnd: false,
  livemode: false,
  ...over,
});

const session = (over: Record<string, unknown> = {}) => ({
  id: 'evt_test_session',
  type: 'checkout.session.completed',
  data: {
    object: {
      id: 'cs_test_1',
      object: 'checkout.session',
      mode: 'subscription',
      subscription: 'sub_test_0001',
      ...over,
    },
  },
});

function setup(answer: () => Promise<SubscriptionSnapshot | null>, others: string[] = []) {
  const fetched: string[] = [];
  const source: SubscriptionSource = {
    retrieve: (id) => {
      fetched.push(id);
      return answer();
    },
  };
  const store = createMemorySubscriptionStore();
  const logs: SubscriptionSyncLog[] = [];
  const handlers = composeHandlers(
    createSubscriptionHandlers({
      erased: false,
      source,
      store,
      now: () => NOW_MS,
      log: (entry) => logs.push(entry),
    }),
    {
      [SUBSCRIPTION_SESSION_EVENT]: () => {
        others.push('payment');
        return Promise.resolve();
      },
    },
  );
  const handle = createWebhookHandler({
    endpointSecret: FAKE_SECRET,
    store: createMemoryEventStore(),
    now: () => NOW_MS,
    handlers,
  });
  const deliver = (overrides: Record<string, unknown>) => {
    const body = eventBody(overrides);
    return handle({
      method: 'POST',
      headers: { 'stripe-signature': header(FAKE_SECRET, NOW_S, body) },
      rawBody: body,
    });
  };
  return { fetched, store, logs, deliver };
}

describe('a completed Checkout session in subscription mode syncs its subscription', () => {
  it('is a handled type, besides the subscription and invoice types', () => {
    const handlers = createSubscriptionHandlers({
      erased: false,
      source: { retrieve: () => Promise.resolve(null) },
      store: createMemorySubscriptionStore(),
    });
    expect(Object.keys(handlers).sort()).toEqual(
      [...SUBSCRIPTION_EVENT_TYPES, SUBSCRIPTION_SESSION_EVENT].sort(),
    );
  });

  it('fetches the subscription the session names and stores what Stripe answers, before it answers', async () => {
    const t = setup(() => Promise.resolve(snapshot({ status: 'trialing' })));
    const res = await t.deliver(session());
    expect(res.status).toBe(200);
    expect(t.fetched).toEqual(['sub_test_0001']);
    expect(t.store.get('sub_test_0001')).toMatchObject({ uid: 'user_1', status: 'trialing' });
  });

  it('reads an expanded subscription object too', async () => {
    const t = setup(() => Promise.resolve(snapshot()));
    await t.deliver(session({ subscription: { id: 'sub_test_0001' } }));
    expect(t.fetched).toEqual(['sub_test_0001']);
  });

  it('leaves a payment-mode session to the payment handler, with no fetch', async () => {
    const others: string[] = [];
    const t = setup(() => Promise.resolve(snapshot()), others);
    const res = await t.deliver(session({ mode: 'payment', subscription: null }));
    expect(res.status).toBe(200);
    expect(others).toEqual(['payment']);
    expect(t.fetched).toEqual([]);
    expect(t.store.size()).toBe(0);
  });

  it('skips a subscription session that names no subscription, with no fetch', async () => {
    const t = setup(() => Promise.resolve(snapshot()));
    await t.deliver(session({ subscription: null }));
    expect(t.fetched).toEqual([]);
    expect(t.logs.map((entry) => entry.code)).toEqual(['no_subscription']);
  });

  it('answers 500 when the fetch fails, so that Stripe sends the event again', async () => {
    const t = setup(() => Promise.reject(new Error('stripe down')));
    const res = await t.deliver(session());
    expect(res.status).toBe(500);
    expect(t.store.size()).toBe(0);
  });

  it('names the subscription only for a session in subscription mode', () => {
    const event = (mode: string) =>
      ({
        id: 'evt_1',
        type: 'checkout.session.completed',
        data: { object: { mode, subscription: 'sub_test_0001' } },
      }) as never;
    expect(subscriptionIdOf(event('subscription'))).toBe('sub_test_0001');
    expect(subscriptionIdOf(event('payment'))).toBeUndefined();
  });
});
