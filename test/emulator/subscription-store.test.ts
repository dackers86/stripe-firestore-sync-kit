import { Timestamp } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';
import { createFirestoreSubscriptionStore } from '../../src/subscriptions/firestore-store.js';
import type { SubscriptionSnapshot } from '../../src/subscriptions/types.js';
import { emulatorDb, uniqueCollection } from './support.js';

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

describe('Firestore subscription store on the emulator', () => {
  it('writes the kept fields, with timestamps for the period end and the fetch time', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('subs');
    expect(await createFirestoreSubscriptionStore(db, { collection }).upsert(snap(), 1_000)).toBe(
      'written',
    );
    const stored = (await db.collection(collection).doc('sub_test_1').get()).data();
    expect(stored).toMatchObject({
      uid: 'user_1',
      customerId: 'cus_test_1',
      status: 'active',
      priceIds: ['price_test_1'],
      cancelAtPeriodEnd: false,
    });
    expect(stored?.['currentPeriodEnd']).toBeInstanceOf(Timestamp);
    expect((stored?.['syncedAt'] as Timestamp).toMillis()).toBe(1_000);
  });

  it('keeps newer state against an older fetch, reading the stored fetch time as a real timestamp, and keeps a cancellation', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('subs');
    const store = createFirestoreSubscriptionStore(db, { collection });
    await store.upsert(snap({ status: 'past_due' }), 2_000);
    expect(await store.upsert(snap({ status: 'active' }), 1_000)).toBe('skipped_older');
    expect(await store.upsert(snap({ status: 'canceled' }), 3_000)).toBe('written');
    expect(await store.upsert(snap({ status: 'active' }), 4_000)).toBe('skipped_terminal');
    const stored = (await db.collection(collection).doc('sub_test_1').get()).data();
    expect(stored?.['status']).toBe('canceled');
  });

  it('ends with the later fetch when two writes for one subscription run at the same time, in either order', async () => {
    const db = emulatorDb();
    for (const order of [
      [100, 200],
      [200, 100],
    ] as const) {
      const collection = uniqueCollection('subs');
      const store = createFirestoreSubscriptionStore(db, { collection });
      await Promise.all(
        order.map((t) => store.upsert(snap({ status: t === 200 ? 'past_due' : 'active' }), t)),
      );
      const stored = (await db.collection(collection).doc('sub_test_1').get()).data();
      expect(stored?.['status']).toBe('past_due');
    }
  });

  it('stores a trial end as a real timestamp, and null when there is none, and a pause then a resume in order', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('subs');
    const store = createFirestoreSubscriptionStore(db, { collection });
    expect(await store.upsert(snap({ status: 'trialing', trialEnd: 1_800_259_200 }), 1_000)).toBe(
      'written',
    );
    const read = async () => (await db.collection(collection).doc('sub_test_1').get()).data();
    expect((await read())?.['trialEnd']).toBeInstanceOf(Timestamp);
    expect(((await read())?.['trialEnd'] as Timestamp).toMillis()).toBe(1_800_259_200_000);
    expect(await store.upsert(snap({ status: 'paused', trialEnd: null }), 2_000)).toBe('written');
    expect(await store.upsert(snap({ status: 'active' }), 3_000)).toBe('written');
    expect(await store.upsert(snap({ status: 'paused' }), 2_500)).toBe('skipped_older');
    expect(await read()).toMatchObject({ status: 'active', trialEnd: null });
  });
});
