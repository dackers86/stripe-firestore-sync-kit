import { describe, expect, it } from 'vitest';
import { createFirestoreSubscriptionStore } from '../src/subscriptions/firestore-store.js';
import { createMemorySubscriptionStore } from '../src/subscriptions/memory-store.js';
import type { SubscriptionSnapshot, SubscriptionStore } from '../src/subscriptions/types.js';
import { createFakeFirestore } from './support/fake-firestore.js';

const snap = (over: Partial<SubscriptionSnapshot & { uid: string }> = {}) => ({
  id: 'sub_test_1',
  customerId: 'cus_test_1',
  uid: 'user_2',
  status: 'active',
  priceIds: ['price_test_1'],
  currentPeriodEnd: 1_800_000_000,
  cancelAtPeriodEnd: false,
  livemode: false,
  ...over,
});

const stores: [string, () => SubscriptionStore][] = [
  ['the memory store', () => createMemorySubscriptionStore()],
  ['the Firestore store', () => createFirestoreSubscriptionStore(createFakeFirestore())],
];

describe.each(stores)('%s keeps the users a subscription moved from', (_name, make) => {
  it('stores the users with the state, gives them back, and settles one at a time', async () => {
    const store = make();
    await store.upsert(
      { ...snap(), movedFrom: ['user_0', 'user_1'] },
      1000,
      await store.revision('sub_test_1'),
    );
    expect(await store.storedUser?.('sub_test_1')).toEqual({
      uid: 'user_2',
      customerId: 'cus_test_1',
      movedFrom: ['user_0', 'user_1'],
    });
    const revision = await store.revision('sub_test_1');
    await store.settleMoved?.('sub_test_1', ['user_0']);
    expect(await store.storedUser?.('sub_test_1')).toMatchObject({ movedFrom: ['user_1'] });
    expect(await store.revision('sub_test_1')).toBe(revision);
    await store.settleMoved?.('sub_test_1', ['user_1', 'user_9']);
    expect(await store.storedUser?.('sub_test_1')).toEqual({
      uid: 'user_2',
      customerId: 'cus_test_1',
    });
  });

  it('replaces the users with the next write, and keeps none when none is given', async () => {
    const store = make();
    await store.upsert(
      { ...snap(), movedFrom: ['user_1'] },
      1000,
      await store.revision('sub_test_1'),
    );
    await store.upsert(snap(), 2000, await store.revision('sub_test_1'));
    expect(await store.storedUser?.('sub_test_1')).toEqual({
      uid: 'user_2',
      customerId: 'cus_test_1',
    });
  });

  it('does nothing when the subscription is not stored', async () => {
    const store = make();
    await store.settleMoved?.('sub_test_1', ['user_1']);
    expect(await store.storedUser?.('sub_test_1')).toBeUndefined();
  });
});

describe('the Firestore document', () => {
  it('has the field only while a user is waiting', async () => {
    const db = createFakeFirestore();
    const store = createFirestoreSubscriptionStore(db);
    await store.upsert(
      { ...snap(), movedFrom: ['user_1'] },
      1000,
      await store.revision('sub_test_1'),
    );
    expect(db.docs.get('stripeSubscriptions/sub_test_1')?.['movedFrom']).toEqual(['user_1']);
    await store.settleMoved?.('sub_test_1', ['user_1']);
    expect(db.docs.get('stripeSubscriptions/sub_test_1')).not.toHaveProperty('movedFrom');
  });
});

describe('the memory store keeps when a subscription is set to end', () => {
  it('stores cancel_at and canceled_at as dates, and null when they are absent', async () => {
    const store = createMemorySubscriptionStore();
    await store.upsert(
      snap({ cancelAt: 1_801_010_611, canceledAt: 1_798_332_233 }),
      1000,
      await store.revision('sub_test_1'),
    );
    expect(store.get('sub_test_1')?.cancelAt).toEqual(new Date(1_801_010_611_000));
    expect(store.get('sub_test_1')?.canceledAt).toEqual(new Date(1_798_332_233_000));
    expect(store.get('sub_test_1')?.cancelAtPeriodEnd).toBe(false);
    await store.upsert(snap(), 2000, await store.revision('sub_test_1'));
    expect(store.get('sub_test_1')?.cancelAt).toBeNull();
    expect(store.get('sub_test_1')?.canceledAt).toBeNull();
  });
});
