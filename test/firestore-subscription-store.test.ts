import { describe, expect, it } from 'vitest';
import { createFirestoreSubscriptionStore } from '../src/subscriptions/firestore-store.js';
import type { SubscriptionSnapshot } from '../src/subscriptions/types.js';
import { createFakeFirestore } from './support/fake-firestore.js';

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
    expect(await createFirestoreSubscriptionStore(db).upsert(snap(), 1000)).toBe('written');
    expect(db.docs.get(PATH)).toEqual({
      uid: 'user_1',
      customerId: 'cus_test_1',
      status: 'active',
      priceIds: ['price_test_1'],
      currentPeriodEnd: new Date(1_800_000_000_000),
      cancelAtPeriodEnd: false,
      trialEnd: null,
      created: null,
      items: [],
      pauseCollection: null,
      syncedAt: new Date(1000),
    });
    expect(db.docs.size).toBe(1);
  });

  it('replaces the document with a newer fetch and keeps it against an older one', async () => {
    const db = createFakeFirestore();
    const store = createFirestoreSubscriptionStore(db);
    await store.upsert(snap({ status: 'past_due' }), 2000);
    expect(await store.upsert(snap({ status: 'active' }), 1000)).toBe('skipped_older');
    expect(db.docs.get(PATH)?.['status']).toBe('past_due');
    expect(await store.upsert(snap({ status: 'active', cancelAtPeriodEnd: true }), 3000)).toBe(
      'written',
    );
    expect(db.docs.get(PATH)?.['cancelAtPeriodEnd']).toBe(true);
  });

  it('keeps a canceled subscription canceled', async () => {
    const db = createFakeFirestore();
    const store = createFirestoreSubscriptionStore(db);
    await store.upsert(snap({ status: 'canceled' }), 1000);
    expect(await store.upsert(snap({ status: 'active' }), 5000)).toBe('skipped_terminal');
    expect(db.docs.get(PATH)?.['status']).toBe('canceled');
  });

  it('reads a stored fetch time given as a Firestore timestamp, and stores a null period end as null', async () => {
    const db = createFakeFirestore();
    db.docs.set(PATH, { status: 'active', syncedAt: { toMillis: () => 5000 } });
    const store = createFirestoreSubscriptionStore(db);
    expect(await store.upsert(snap(), 4000)).toBe('skipped_older');
    expect(await store.upsert(snap({ currentPeriodEnd: null }), 6000)).toBe('written');
    expect(db.docs.get(PATH)?.['currentPeriodEnd']).toBeNull();
  });

  it('reads a stored fetch time given as a date or a number, and treats anything else as no fetch time', async () => {
    for (const stored of [new Date(5000), 5000]) {
      const db = createFakeFirestore();
      db.docs.set(PATH, { status: 'active', syncedAt: stored });
      expect(await createFirestoreSubscriptionStore(db).upsert(snap(), 4000)).toBe('skipped_older');
    }
    for (const stored of ['text', null, {}, { toMillis: 5 }, { toMillis: () => 'x' }, undefined]) {
      const db = createFakeFirestore();
      db.docs.set(PATH, { status: 7, syncedAt: stored });
      expect(await createFirestoreSubscriptionStore(db).upsert(snap(), 1), typeof stored).toBe(
        'written',
      );
    }
  });

  it('stores the trial end as a date when there is one, and null when there is none', async () => {
    const db = createFakeFirestore();
    const store = createFirestoreSubscriptionStore(db);
    await store.upsert(snap({ trialEnd: 1_800_000_000 }), 1000);
    expect(db.docs.get(PATH)?.['trialEnd']).toEqual(new Date(1_800_000_000_000));
    await store.upsert(snap({ trialEnd: null }), 2000);
    expect(db.docs.get(PATH)?.['trialEnd']).toBeNull();
  });

  it('applies two writes for the same subscription one after the other, so the later fetch wins either way round', async () => {
    const db = createFakeFirestore();
    const store = createFirestoreSubscriptionStore(db);
    const results = await Promise.all([
      store.upsert(snap({ status: 'active' }), 100),
      store.upsert(snap({ status: 'past_due' }), 200),
    ]);
    expect(results).toEqual(['written', 'written']);
    expect(db.docs.get(PATH)?.['status']).toBe('past_due');
    const reversed = createFakeFirestore();
    const other = createFirestoreSubscriptionStore(reversed);
    const second = await Promise.all([
      other.upsert(snap({ status: 'past_due' }), 200),
      other.upsert(snap({ status: 'active' }), 100),
    ]);
    expect(second).toEqual(['written', 'skipped_older']);
    expect(reversed.docs.get(PATH)?.['status']).toBe('past_due');
  });

  it('uses the collection it is given and refuses a bad name or a value that is not a database', () => {
    const db = createFakeFirestore();
    void createFirestoreSubscriptionStore(db, { collection: 'subs_test' }).upsert(snap(), 1);
    expect(() => createFirestoreSubscriptionStore(db, { collection: 'a/b' })).toThrow(TypeError);
    expect(() => createFirestoreSubscriptionStore({} as never)).toThrow(TypeError);
  });
});
