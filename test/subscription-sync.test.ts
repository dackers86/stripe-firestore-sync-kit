import { vi, describe, expect, it } from 'vitest';
import { createWebhookHandler } from '../src/webhook/handler.js';
import { composeHandlers } from '../src/webhook/compose.js';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { createMemorySubscriptionStore } from '../src/subscriptions/memory-store.js';
import {
  SUBSCRIPTION_EVENT_TYPES,
  createSubscriptionHandlers,
  subscriptionIdOf,
  type SubscriptionSyncLog,
} from '../src/subscriptions/sync.js';
import type { SubscriptionSnapshot, SubscriptionSource } from '../src/subscriptions/types.js';
import { FAKE_SECRET, eventBody, header } from './support/sign.js';

// These tests drive the rounds by hand, so the random wait between two tries is left out: the tries then follow each other as they did before it.
vi.mock('../src/retry-on-conflict.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/retry-on-conflict.js')>();
  return {
    ...real,
    retryOnConflict: <T>(attempt: () => Promise<T>, attempts?: number) =>
      real.retryOnConflict(attempt, attempts, () => Promise.resolve()),
  };
});

const NOW_MS = Date.parse('2026-11-19T12:00:00Z');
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

/** A source whose answers a test controls; it records every fetch. */
function fakeSource(answer: () => Promise<SubscriptionSnapshot | null>) {
  const fetched: string[] = [];
  const source: SubscriptionSource = {
    retrieve: (id) => {
      fetched.push(id);
      return answer();
    },
  };
  return { source, fetched };
}

function setup(source: SubscriptionSource, clock: () => number = () => NOW_MS) {
  const events = createMemoryEventStore();
  const store = createMemorySubscriptionStore();
  const logs: SubscriptionSyncLog[] = [];
  const handle = createWebhookHandler({
    endpointSecret: FAKE_SECRET,
    store: events,
    now: () => NOW_MS,
    handlers: createSubscriptionHandlers({
      erased: false,
      source,
      store,
      now: clock,
      log: (e) => logs.push(e),
    }),
  });
  const deliver = (overrides: Record<string, unknown>) => {
    const body = eventBody(overrides);
    return handle({
      method: 'POST',
      headers: { 'stripe-signature': header(FAKE_SECRET, NOW_S, body) },
      rawBody: body,
    });
  };
  return { events, store, logs, deliver };
}
const subscriptionEvent = (id: string, type: string, status = 'active') => ({
  id,
  type,
  data: { object: { id: 'sub_test_0001', object: 'subscription', status } },
});

describe('subscription sync', () => {
  it('handles the subscription and invoice events and a completed subscription session, and no others', () => {
    const { source } = fakeSource(() => Promise.resolve(null));
    const handlers = createSubscriptionHandlers({
      erased: false,
      source,
      store: createMemorySubscriptionStore(),
    });
    expect(Object.keys(handlers).sort()).toEqual(
      [...SUBSCRIPTION_EVENT_TYPES, 'checkout.session.completed'].sort(),
    );
  });

  it('writes the state fetched from Stripe, not the state the event body claims', async () => {
    const { source, fetched } = fakeSource(() => Promise.resolve(snapshot({ status: 'past_due' })));
    const { deliver, store } = setup(source);
    const res = await deliver(
      subscriptionEvent('evt_test_1', 'customer.subscription.created', 'active'),
    );
    expect(res.status).toBe(200);
    expect(fetched).toEqual(['sub_test_0001']);
    expect(store.get('sub_test_0001')).toMatchObject({
      uid: 'user_1',
      status: 'past_due',
      priceIds: ['price_test_1'],
    });
  });

  it('answers a duplicate delivery without fetching or writing again', async () => {
    const { source, fetched } = fakeSource(() => Promise.resolve(snapshot()));
    const { deliver, store } = setup(source);
    const event = subscriptionEvent('evt_test_2', 'customer.subscription.updated');
    await deliver(event);
    const repeat = await deliver(event);
    expect(repeat.body).toMatchObject({ duplicate: true });
    expect(fetched).toHaveLength(1);
    expect(store.size()).toBe(1);
  });

  it('keeps the newer state when two events are handled at the same time and the older fetch finishes last', async () => {
    const pending: ((s: SubscriptionSnapshot) => void)[] = [];
    const { source } = fakeSource(() => new Promise((resolve) => pending.push(resolve)));
    let clock = 100;
    const { deliver, store } = setup(source, () => clock);
    const first = deliver(subscriptionEvent('evt_test_3', 'customer.subscription.updated'));
    const tick = () => new Promise((r) => setTimeout(r, 0));
    await tick();
    clock = 200;
    const second = deliver(subscriptionEvent('evt_test_4', 'customer.subscription.updated'));
    await tick();
    expect(pending).toHaveLength(2);
    pending[1]?.(snapshot({ status: 'past_due' }));
    await second;
    pending[0]?.(snapshot({ status: 'active' }));
    await tick();
    expect(pending).toHaveLength(3); // the first one's record changed: it fetches again
    pending[2]?.(snapshot({ status: 'past_due' }));
    expect((await first).status).toBe(200);
    expect(store.get('sub_test_0001')?.status).toBe('past_due');
  });

  it('stores a deleted subscription as canceled and never lets an older state undo it', async () => {
    let answer = snapshot({ status: 'canceled', cancelAtPeriodEnd: false });
    const { source } = fakeSource(() => Promise.resolve(answer));
    const { deliver, store, logs } = setup(source);
    await deliver(subscriptionEvent('evt_test_5', 'customer.subscription.deleted', 'canceled'));
    expect(store.get('sub_test_0001')?.status).toBe('canceled');
    answer = snapshot({ status: 'active' });
    await deliver(subscriptionEvent('evt_test_6', 'customer.subscription.updated'));
    expect(store.get('sub_test_0001')?.status).toBe('canceled');
    expect(logs.map((l) => l.code)).toEqual(['written', 'skipped_terminal']);
  });

  it('finds the subscription of an invoice event under its parent, as an id or an object, and ignores an invoice without one', async () => {
    const { source, fetched } = fakeSource(() => Promise.resolve(snapshot()));
    const { deliver, store, logs } = setup(source);
    const invoice = (id: string, subscription: unknown) => ({
      id,
      type: 'invoice.paid',
      data: { object: { id: 'in_test_1', parent: { subscription_details: { subscription } } } },
    });
    await deliver(invoice('evt_test_7', 'sub_test_0001'));
    await deliver(invoice('evt_test_8', { id: 'sub_test_0001' }));
    await deliver({
      id: 'evt_test_9',
      type: 'invoice.payment_failed',
      data: { object: { id: 'in_test_2' } },
    });
    expect(fetched).toEqual(['sub_test_0001', 'sub_test_0001']);
    expect(store.size()).toBe(1);
    expect(logs.map((l) => l.code)).toEqual(['written', 'written', 'no_subscription']);
  });

  it('writes nothing for a subscription without a user id, a live one, or one Stripe does not know', async () => {
    for (const answer of [snapshot({ uid: undefined }), snapshot({ livemode: true }), null]) {
      const { source } = fakeSource(() => Promise.resolve(answer));
      const { deliver, store } = setup(source);
      const res = await deliver(subscriptionEvent('evt_test_10', 'customer.subscription.updated'));
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ outcome: 'skipped' });
      expect(store.size()).toBe(0);
    }
  });

  it('answers 500 and records nothing when the record keeps changing during every fetch', async () => {
    const t: { store?: ReturnType<typeof createMemorySubscriptionStore> } = {};
    let fetches = 0;
    const { source } = fakeSource(async () => {
      fetches += 1;
      const store = t.store as ReturnType<typeof createMemorySubscriptionStore>;
      // another writer gets in during each fetch
      await store.upsert(
        { ...snapshot(), uid: 'user_1' },
        fetches,
        await store.revision('sub_test_0001'),
      );
      return snapshot({ status: 'past_due' });
    });
    const world = setup(source);
    t.store = world.store;
    const res = await world.deliver(
      subscriptionEvent('evt_test_12', 'customer.subscription.updated'),
    );
    expect(res.status).toBe(500);
    expect(fetches).toBe(5);
    expect(world.events.size()).toBe(0);
    expect(world.store.get('sub_test_0001')?.status).toBe('active');
  });

  it('answers 500 and records nothing when the fetch fails, and the retry then succeeds', async () => {
    let fail = true;
    const { source } = fakeSource(() =>
      fail ? Promise.reject(new Error('network')) : Promise.resolve(snapshot()),
    );
    const { deliver, store, events } = setup(source);
    const event = subscriptionEvent('evt_test_11', 'customer.subscription.updated');
    expect((await deliver(event)).status).toBe(500);
    expect(events.size()).toBe(0);
    fail = false;
    expect((await deliver(event)).status).toBe(200);
    expect(store.size()).toBe(1);
  });
});

describe('subscriptionIdOf', () => {
  const event = (type: string, data: unknown) => ({
    id: 'evt_x',
    type,
    livemode: false as const,
    data,
  });
  it('reads only well-formed subscription ids', () => {
    expect(
      subscriptionIdOf(event('customer.subscription.updated', { object: { id: 'sub_ok_1' } })),
    ).toBe('sub_ok_1');
    expect(
      subscriptionIdOf(event('customer.subscription.updated', { object: { id: 'cus_1' } })),
    ).toBeUndefined();
    expect(
      subscriptionIdOf(event('customer.subscription.updated', { object: { id: 'sub_ ../x' } })),
    ).toBeUndefined();
    for (const data of [undefined, null, 'x', [], { object: null }, { object: [] }]) {
      expect(subscriptionIdOf(event('invoice.paid', data))).toBeUndefined();
    }
  });
});

describe('sync next to another handler for the same event type', () => {
  it('runs both through composeHandlers, records the event once, and is safe to run twice', async () => {
    const { source, fetched } = fakeSource(() => Promise.resolve(snapshot()));
    const store = createMemorySubscriptionStore();
    const events = createMemoryEventStore();
    const other: string[] = [];
    const handlers = composeHandlers(
      createSubscriptionHandlers({ erased: false, source, store, now: () => NOW_MS }),
      {
        'invoice.paid': () => {
          other.push('document');
          return Promise.resolve();
        },
      },
    );
    const handle = createWebhookHandler({
      endpointSecret: FAKE_SECRET,
      store: events,
      now: () => NOW_MS,
      handlers,
    });
    const data = {
      object: {
        id: 'in_test_1',
        parent: { subscription_details: { subscription: 'sub_test_0001' } },
      },
    };
    const body = eventBody({ id: 'evt_test_20', type: 'invoice.paid', data });
    const request = {
      method: 'POST',
      headers: { 'stripe-signature': header(FAKE_SECRET, NOW_S, body) },
      rawBody: body,
    };
    expect((await handle(request)).status).toBe(200);
    expect(other).toEqual(['document']);
    expect(fetched).toEqual(['sub_test_0001']);
    expect(events.size()).toBe(1);
    // the same event run again by a retry (for example after the other handler failed) leaves the same stored state
    const before = store.get('sub_test_0001');
    await handlers['invoice.paid']?.({
      id: 'evt_test_20',
      type: 'invoice.paid',
      livemode: false,
      data,
    });
    expect(store.get('sub_test_0001')).toEqual(before);
  });
});
