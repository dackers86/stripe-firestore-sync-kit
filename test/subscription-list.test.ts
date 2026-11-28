import { describe, expect, it } from 'vitest';
import { createFirestoreSubscriptionStore } from '../src/subscriptions/firestore-store.js';
import { createMemorySubscriptionStore } from '../src/subscriptions/memory-store.js';
import type { SubscriptionSnapshot, SubscriptionStore } from '../src/subscriptions/types.js';
import { createFakeFirestore } from './support/fake-firestore.js';
import { upsert } from './support/upsert.js';

const snap = (
  over: Partial<SubscriptionSnapshot & { uid: string }> = {},
): SubscriptionSnapshot & { uid: string } => ({
  id: 'sub_test_1',
  customerId: 'cus_test_1',
  uid: 'user_1',
  status: 'active',
  priceIds: ['price_test_1'],
  currentPeriodEnd: 1_800_000_000,
  cancelAtPeriodEnd: false,
  created: 1_700_000_000,
  livemode: false,
  ...over,
});

const kinds: [string, () => SubscriptionStore][] = [
  ['memory', () => createMemorySubscriptionStore()],
  ['Firestore (fake)', () => createFirestoreSubscriptionStore(createFakeFirestore())],
];

describe.each(kinds)('listForUser on the %s store', (_name, make) => {
  it('lists the stored subscriptions of one user and no one else’s, with status, prices and creation time', async () => {
    const store = make();
    await upsert(store, snap({ id: 'sub_test_1' }), 1);
    await upsert(
      store,
      snap({ id: 'sub_test_2', status: 'canceled', priceIds: ['price_a', 'price_b'], created: 5 }),
      1,
    );
    await upsert(store, snap({ id: 'sub_test_3', uid: 'user_2' }), 1);
    const { subscriptions, truncated } = await store.listForUser('user_1', 10);
    expect(truncated).toBe(false);
    expect([...subscriptions].sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      {
        id: 'sub_test_1',
        status: 'active',
        priceIds: ['price_test_1'],
        createdMs: 1_700_000_000_000,
      },
      { id: 'sub_test_2', status: 'canceled', priceIds: ['price_a', 'price_b'], createdMs: 5_000 },
    ]);
  });

  it('answers an empty list for a user with none', async () => {
    expect(await make().listForUser('user_9', 10)).toEqual({ subscriptions: [], truncated: false });
  });

  it('keeps to the limit and says when there are more', async () => {
    const store = make();
    for (const id of ['sub_test_1', 'sub_test_2', 'sub_test_3'])
      await upsert(store, snap({ id }), 1);
    const exact = await store.listForUser('user_1', 3);
    expect([exact.subscriptions.length, exact.truncated]).toEqual([3, false]);
    const cut = await store.listForUser('user_1', 2);
    expect([cut.subscriptions.length, cut.truncated]).toEqual([2, true]);
  });

  it('reads the creation time as 0 when none was stored', async () => {
    const store = make();
    await upsert(store, snap({ created: null }), 1);
    expect((await store.listForUser('user_1', 5)).subscriptions[0]?.createdMs).toBe(0);
  });
});

describe('createFirestoreSubscriptionStore listForUser', () => {
  it('refuses an empty user id and a limit that is not a positive whole number', async () => {
    const store = createFirestoreSubscriptionStore(createFakeFirestore());
    await expect(store.listForUser('', 5)).rejects.toThrow(TypeError);
    await expect(store.listForUser('user_1', 0)).rejects.toThrow(TypeError);
    await expect(store.listForUser('user_1', 1.5)).rejects.toThrow(TypeError);
  });

  it('stores the creation time as a date, and null when it is not known', async () => {
    const db = createFakeFirestore();
    const store = createFirestoreSubscriptionStore(db);
    await upsert(store, snap(), 1);
    await upsert(store, snap({ id: 'sub_test_2', created: null }), 1);
    expect(db.docs.get('stripeSubscriptions/sub_test_1')?.['created']).toEqual(
      new Date(1_700_000_000_000),
    );
    expect(db.docs.get('stripeSubscriptions/sub_test_2')?.['created']).toBeNull();
  });

  it('skips a document that does not belong to the user or has no status', async () => {
    const db = createFakeFirestore();
    const store = createFirestoreSubscriptionStore(db);
    await upsert(store, snap(), 1);
    db.docs.set('stripeSubscriptions/sub_test_bad', { uid: 'user_1', priceIds: 'x' });
    const { subscriptions } = await store.listForUser('user_1', 5);
    expect(subscriptions.map((s) => s.id)).toEqual(['sub_test_1']);
  });
});
