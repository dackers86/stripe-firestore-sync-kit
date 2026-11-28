import { describe, expect, it } from 'vitest';
import { createFirestoreSubscriptionStore } from '../../src/subscriptions/firestore-store.js';
import { createSubscriptionHandlers } from '../../src/subscriptions/sync.js';
import type { SubscriptionSnapshot, SubscriptionSource } from '../../src/subscriptions/types.js';
import { createWebhookHandler } from '../../src/webhook/handler.js';
import { createFirestoreEventStore } from '../../src/webhook/firestore-store.js';
import { FAKE_SECRET, eventBody, header } from '../support/sign.js';
import { emulatorDb, uniqueCollection } from './support.js';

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

/** The whole path on the emulator: signed event, webhook handler, Firestore event record, fetch from a fake Stripe, Firestore subscription document. */
function setup(source: SubscriptionSource, clock: () => number = () => NOW_MS) {
  const db = emulatorDb();
  const events = uniqueCollection('events');
  const subs = uniqueCollection('subs');
  const handle = createWebhookHandler({
    endpointSecret: FAKE_SECRET,
    store: createFirestoreEventStore(db, { collection: events }),
    now: () => NOW_MS,
    handlers: createSubscriptionHandlers({
      erased: false,
      source,
      store: createFirestoreSubscriptionStore(db, { collection: subs }),
      now: clock,
    }),
  });
  const deliver = (id: string, type = 'customer.subscription.updated') => {
    const body = eventBody({
      id,
      type,
      data: { object: { id: 'sub_test_0001', object: 'subscription' } },
    });
    return handle({
      method: 'POST',
      headers: { 'stripe-signature': header(FAKE_SECRET, NOW_S, body) },
      rawBody: body,
    });
  };
  const subscription = async () => (await db.collection(subs).doc('sub_test_0001').get()).data();
  const eventExists = async (id: string) => (await db.collection(events).doc(id).get()).exists;
  return { deliver, subscription, eventExists };
}

describe('subscription sync on the emulator', () => {
  it('writes the fetched state, records the event, and answers a repeat without fetching again', async () => {
    let fetches = 0;
    const { deliver, subscription, eventExists } = setup({
      retrieve: () => {
        fetches += 1;
        return Promise.resolve(snapshot({ status: 'past_due' }));
      },
    });
    expect((await deliver('evt_test_1')).status).toBe(200);
    expect((await subscription())?.['status']).toBe('past_due');
    expect(await eventExists('evt_test_1')).toBe(true);
    expect((await deliver('evt_test_1')).body).toMatchObject({ duplicate: true });
    expect(fetches).toBe(1);
  });

  it('keeps the newer state when two events run at the same time and the older fetch finishes last', async () => {
    const pending: ((s: SubscriptionSnapshot) => void)[] = [];
    let clock = 100;
    const { deliver, subscription } = setup(
      { retrieve: () => new Promise((resolve) => pending.push(resolve)) },
      () => clock,
    );
    const first = deliver('evt_test_2');
    await new Promise((r) => setTimeout(r, 100));
    clock = 200;
    const second = deliver('evt_test_3');
    await new Promise((r) => setTimeout(r, 100));
    expect(pending).toHaveLength(2);
    pending[1]?.(snapshot({ status: 'past_due' }));
    await second;
    pending[0]?.(snapshot({ status: 'active' }));
    // the record changed during the first one's fetch, so it fetches again
    for (let i = 0; i < 100 && pending.length < 3; i += 1)
      await new Promise((r) => setTimeout(r, 100));
    expect(pending).toHaveLength(3);
    pending[2]?.(snapshot({ status: 'past_due' }));
    expect((await first).status).toBe(200);
    expect((await subscription())?.['status']).toBe('past_due');
  });

  it('stores a deleted subscription as canceled and does not let a later active fetch undo it', async () => {
    let answer = snapshot({ status: 'canceled' });
    const { deliver, subscription } = setup({ retrieve: () => Promise.resolve(answer) });
    await deliver('evt_test_4', 'customer.subscription.deleted');
    answer = snapshot({ status: 'active' });
    await deliver('evt_test_5');
    expect((await subscription())?.['status']).toBe('canceled');
  });

  it('answers 500 and records no event when the fetch fails, and the retry then writes the state', async () => {
    let fail = true;
    const { deliver, subscription, eventExists } = setup({
      retrieve: () => (fail ? Promise.reject(new Error('network')) : Promise.resolve(snapshot())),
    });
    expect((await deliver('evt_test_6')).status).toBe(500);
    expect(await eventExists('evt_test_6')).toBe(false);
    expect(await subscription()).toBeUndefined();
    fail = false;
    expect((await deliver('evt_test_6')).status).toBe(200);
    expect((await subscription())?.['status']).toBe('active');
  });
});
