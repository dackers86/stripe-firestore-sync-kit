import { describe, expect, it } from 'vitest';
import { createFirestoreSubscriptionStore } from '../src/subscriptions/firestore-store.js';
import type { SubscriptionSnapshot } from '../src/subscriptions/types.js';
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
  livemode: false,
  ...over,
});
const PATH = 'stripeSubscriptions/sub_test_1';

describe('createFirestoreSubscriptionStore', () => {
  it('writes one document with the kept fields, dates for the period end and the fetch time, and nothing else', async () => {
    const db = createFakeFirestore();
    expect(await upsert(createFirestoreSubscriptionStore(db), snap(), 1000)).toBe('written');
    expect(db.docs.get(PATH)).toEqual({
      uid: 'user_1',
      customerId: 'cus_test_1',
      status: 'active',
      priceIds: ['price_test_1'],
      currentPeriodEnd: new Date(1_800_000_000_000),
      cancelAtPeriodEnd: false,
      cancelAt: null,
      canceledAt: null,
      trialEnd: null,
      created: null,
      items: [],
      pauseCollection: null,
      requiresAttention: null,
      syncedAt: new Date(1000),
      revision: expect.any(String) as unknown,
    });
    expect(db.docs.size).toBe(1);
  });

  it('replaces the document, and keeps it against a write made from an earlier revision', async () => {
    const db = createFakeFirestore();
    const store = createFirestoreSubscriptionStore(db);
    const before = await store.revision('sub_test_1');
    await upsert(store, snap({ status: 'past_due' }), 2000);
    expect(await store.upsert(snap({ status: 'active' }), 9000, before)).toBe('conflict');
    expect(db.docs.get(PATH)?.['status']).toBe('past_due');
    expect(await upsert(store, snap({ status: 'active', cancelAtPeriodEnd: true }), 3000)).toBe(
      'written',
    );
    expect(db.docs.get(PATH)?.['cancelAtPeriodEnd']).toBe(true);
  });

  it('keeps a canceled subscription canceled', async () => {
    const db = createFakeFirestore();
    const store = createFirestoreSubscriptionStore(db);
    await upsert(store, snap({ status: 'canceled' }), 1000);
    expect(await upsert(store, snap({ status: 'active' }), 5000)).toBe('skipped_terminal');
    expect(db.docs.get(PATH)?.['status']).toBe('canceled');
  });

  it('stores a null period end as null', async () => {
    const db = createFakeFirestore();
    await upsert(createFirestoreSubscriptionStore(db), snap({ currentPeriodEnd: null }), 6000);
    expect(db.docs.get(PATH)?.['currentPeriodEnd']).toBeNull();
  });

  it('takes a document written without a revision, and sees a later write of that kind', async () => {
    for (const stored of [new Date(5000), { toMillis: () => 5000 }, 5000, 'text', undefined]) {
      const db = createFakeFirestore();
      db.docs.set(PATH, { status: 'active', syncedAt: stored });
      const store = createFirestoreSubscriptionStore(db);
      // an older fetch time than the stored one orders nothing
      expect(await upsert(store, snap({ status: 'past_due' }), 1), typeof stored).toBe('written');
      expect(db.docs.get(PATH)?.['status']).toBe('past_due');
    }
    const db = createFakeFirestore();
    const store = createFirestoreSubscriptionStore(db);
    await upsert(store, snap(), 1000);
    const before = await store.revision('sub_test_1');
    // an earlier version of the kit replaces the whole document, without a revision, also at the same time
    db.docs.set(PATH, { status: 'past_due', syncedAt: new Date(1000) });
    expect(await store.upsert(snap(), 2000, before)).toBe('conflict');
  });

  it('stores the trial end as a date when there is one, and null when there is none', async () => {
    const db = createFakeFirestore();
    const store = createFirestoreSubscriptionStore(db);
    await upsert(store, snap({ trialEnd: 1_800_000_000 }), 1000);
    expect(db.docs.get(PATH)?.['trialEnd']).toEqual(new Date(1_800_000_000_000));
    await upsert(store, snap({ trialEnd: null }), 2000);
    expect(db.docs.get(PATH)?.['trialEnd']).toBeNull();
  });

  it('stores cancel_at and canceled_at as dates when there are some, and null when there are none', async () => {
    const db = createFakeFirestore();
    const store = createFirestoreSubscriptionStore(db);
    await upsert(store, snap({ cancelAt: 1_801_010_611, canceledAt: 1_798_332_233 }), 1000);
    expect(db.docs.get(PATH)?.['cancelAt']).toEqual(new Date(1_801_010_611_000));
    expect(db.docs.get(PATH)?.['canceledAt']).toEqual(new Date(1_798_332_233_000));
    expect(db.docs.get(PATH)?.['cancelAtPeriodEnd']).toBe(false);
    await upsert(store, snap({ cancelAt: null, canceledAt: null }), 2000);
    expect(db.docs.get(PATH)?.['cancelAt']).toBeNull();
    expect(db.docs.get(PATH)?.['canceledAt']).toBeNull();
  });

  it('accepts one of two writes made from the same revision, whichever commits first', async () => {
    for (const statuses of [
      ['active', 'past_due'],
      ['past_due', 'active'],
    ]) {
      const db = createFakeFirestore();
      const store = createFirestoreSubscriptionStore(db);
      const revision = await store.revision('sub_test_1');
      const results = await Promise.all(
        statuses.map((status, i) => store.upsert(snap({ status }), 100 + i, revision)),
      );
      expect(results).toEqual(['written', 'conflict']);
      expect(db.docs.get(PATH)?.['status']).toBe(statuses[0]);
    }
  });

  it('uses the collection it is given and refuses a bad name or a value that is not a database', async () => {
    const db = createFakeFirestore();
    await upsert(createFirestoreSubscriptionStore(db, { collection: 'subs_test' }), snap(), 1);
    expect(() => createFirestoreSubscriptionStore(db, { collection: 'a/b' })).toThrow(TypeError);
    expect(() => createFirestoreSubscriptionStore({} as never)).toThrow(TypeError);
  });
});

describe('storedUser', () => {
  it('reads the user and customer of a stored subscription, and nothing for an absent one', async () => {
    const db = createFakeFirestore();
    const store = createFirestoreSubscriptionStore(db);
    expect(await store.storedUser?.('sub_test_1')).toBeUndefined();
    await upsert(store, snap(), 1000);
    expect(await store.storedUser?.('sub_test_1')).toEqual({
      uid: 'user_1',
      customerId: 'cus_test_1',
    });
  });

  it('answers nothing for a document without a user id or a customer id', async () => {
    const db = createFakeFirestore();
    db.docs.set(PATH, { status: 'active' });
    expect(await createFirestoreSubscriptionStore(db).storedUser?.('sub_test_1')).toBeUndefined();
  });
});
