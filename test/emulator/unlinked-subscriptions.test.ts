import { describe, expect, it } from 'vitest';
import { createFirestoreSubscriptionStore } from '../../src/subscriptions/firestore-store.js';
import { createFirestoreUnlinkedStore } from '../../src/subscriptions/unlinked-firestore-store.js';
import {
  attachUnlinkedSubscriptions,
  countUnlinkedSubscriptions,
} from '../../src/subscriptions/unlinked.js';
import { createSubscriptionHandlers } from '../../src/subscriptions/sync.js';
import type { SubscriptionSnapshot, SubscriptionSource } from '../../src/subscriptions/types.js';
import type { WebhookEvent } from '../../src/webhook/handler.js';
import { emulatorDb, uniqueCollection } from './support.js';

const snap = (over: Partial<SubscriptionSnapshot> = {}): SubscriptionSnapshot => ({
  id: 'sub_test_1',
  customerId: 'cus_test_1',
  uid: undefined,
  status: 'active',
  priceIds: ['price_test_1'],
  currentPeriodEnd: 1_800_000_000,
  cancelAtPeriodEnd: false,
  created: 1_700_000_000,
  livemode: false,
  ...over,
});
const subEvent = (id: string) =>
  ({
    id: 'evt_test_1',
    type: 'customer.subscription.updated',
    data: { object: { id } },
  }) as unknown as WebhookEvent;

describe('the Firestore unlinked-subscription store on the emulator', () => {
  it('keeps, lists by customer, keeps the newer state, counts within a limit and removes once', async () => {
    const db = emulatorDb();
    const store = createFirestoreUnlinkedStore(db, {
      collection: uniqueCollection('unlinked'),
      ttlDays: 5,
    });
    const base = { customerId: 'cus_test_1', status: 'active', priceIds: ['price_test_1'] };
    expect(await store.put({ ...base, id: 'sub_test_1', observedAtMs: 2_000 })).toBe('written');
    expect(
      await store.put({ ...base, id: 'sub_test_1', status: 'incomplete', observedAtMs: 1_000 }),
    ).toBe('skipped_older');
    await store.put({ ...base, id: 'sub_test_2', observedAtMs: 1_000 });
    await store.put({ ...base, id: 'sub_test_3', customerId: 'cus_test_2', observedAtMs: 1_000 });
    const own = await store.listForCustomer('cus_test_1', 10);
    expect(own.records.map((r) => [r.id, r.status]).sort()).toEqual([
      ['sub_test_1', 'active'],
      ['sub_test_2', 'active'],
    ]);
    expect(await countUnlinkedSubscriptions(store, 2)).toEqual({ count: 2, atLeast: true });
    expect(await countUnlinkedSubscriptions(store)).toEqual({ count: 3, atLeast: false });
    expect(await store.remove('sub_test_1')).toBe(true);
    expect(await store.remove('sub_test_1')).toBe(false);
  });

  it('writes the record with only ids, the status, the time and an expiry date', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('unlinked');
    await createFirestoreUnlinkedStore(db, { collection, ttlDays: 1 }).put({
      id: 'sub_test_1',
      customerId: 'cus_test_1',
      status: 'active',
      priceIds: ['price_test_1'],
      observedAtMs: 86_400_000,
    });
    const data = (await db.collection(collection).doc('sub_test_1').get()).data();
    expect(Object.keys(data ?? {}).sort()).toEqual([
      'customerId',
      'expiresAt',
      'observedAtMs',
      'priceIds',
      'status',
    ]);
  });

  it('attaches the subscription when the customer is linked: a user document, the hook run, the record gone, and a repeat changes nothing', async () => {
    const db = emulatorDb();
    const unlinked = createFirestoreUnlinkedStore(db, { collection: uniqueCollection('unlinked') });
    const subscriptions = createFirestoreSubscriptionStore(db, {
      collection: uniqueCollection('subs'),
    });
    const state: { linked: string | undefined } = { linked: undefined };
    const source: SubscriptionSource = {
      retrieve: () => Promise.resolve(snap({ uid: state.linked })),
    };
    const hooked: string[] = [];
    let clock = 1_000;
    const options = {
      erased: false as const,
      source,
      store: subscriptions,
      unlinked,
      now: () => (clock += 10),
      afterWrite: (s: { id: string; uid: string }) => {
        hooked.push(`${s.id}:${s.uid}`);
        return Promise.resolve();
      },
    };
    const handlers = createSubscriptionHandlers(options);
    expect(await handlers['customer.subscription.updated'](subEvent('sub_test_1'))).toEqual({
      skipped: 'no_uid',
    });
    expect((await unlinked.list(5)).records).toHaveLength(1);
    expect((await subscriptions.listForUser('user_1', 5)).subscriptions).toEqual([]);
    state.linked = 'user_1';
    expect(await attachUnlinkedSubscriptions(options, 'cus_test_1')).toEqual({
      attached: 1,
      remaining: 0,
      truncated: false,
    });
    expect((await subscriptions.listForUser('user_1', 5)).subscriptions).toMatchObject([
      { id: 'sub_test_1', status: 'active' },
    ]);
    expect(hooked).toEqual(['sub_test_1:user_1']);
    expect((await unlinked.list(5)).records).toEqual([]);
    expect(await attachUnlinkedSubscriptions(options, 'cus_test_1')).toEqual({
      attached: 0,
      remaining: 0,
      truncated: false,
    });
    expect(hooked).toHaveLength(1);
  });
});
