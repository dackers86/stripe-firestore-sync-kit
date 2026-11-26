import { Timestamp } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';
import { createSubscriptionClaims } from '../../src/claims/subscription-claims.js';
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

describe('Firestore subscription store: the subscriptions of one user, on the emulator', () => {
  it('lists the documents of one user only, keeps to the limit and says when there are more', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('subs');
    const store = createFirestoreSubscriptionStore(db, { collection });
    for (const id of ['sub_test_1', 'sub_test_2', 'sub_test_3'])
      await store.upsert(snap({ id, created: 1_700_000_000 }), 1_000);
    await store.upsert(snap({ id: 'sub_test_4', uid: 'user_2' }), 1_000);
    const all = await store.listForUser('user_1', 10);
    expect(all.truncated).toBe(false);
    expect(all.subscriptions.map((s) => s.id).sort()).toEqual([
      'sub_test_1',
      'sub_test_2',
      'sub_test_3',
    ]);
    expect(all.subscriptions[0]).toMatchObject({ status: 'active', createdMs: 1_700_000_000_000 });
    const cut = await store.listForUser('user_1', 2);
    expect([cut.subscriptions.length, cut.truncated]).toEqual([2, true]);
    expect((await store.listForUser('user_9', 2)).subscriptions).toEqual([]);
  });

  it('keeps the entitlement through a failed first payment and a paid second subscription, in either write order and when both are written at once', async () => {
    const db = emulatorDb();
    const orders: ('failed-first' | 'paid-first' | 'together')[] = [
      'failed-first',
      'paid-first',
      'together',
    ];
    for (const order of orders) {
      const collection = uniqueCollection('subs');
      const store = createFirestoreSubscriptionStore(db, { collection });
      let claims: Record<string, unknown> | null = null;
      const hook = createSubscriptionClaims({
        auth: {
          getUser: () => Promise.resolve({ customClaims: claims ?? undefined }),
          setCustomUserClaims: (_uid, c) => {
            claims = c;
            return Promise.resolve();
          },
        },
        subscriptions: store,
      });
      const write = async (s: ReturnType<typeof snap>, at: number) => {
        if ((await store.upsert(s, at)) === 'written') await hook(s);
      };
      const failed = snap({ id: 'sub_test_failed', status: 'incomplete', created: 100 });
      const paid = snap({ id: 'sub_test_paid', status: 'active', created: 200 });
      if (order === 'failed-first') {
        await write(failed, 1_000);
        await write(paid, 2_000);
      } else if (order === 'paid-first') {
        await write(paid, 1_000);
        await write(failed, 2_000);
      } else {
        await Promise.all([write(failed, 1_000), write(paid, 1_000)]);
      }
      expect(claims, order).toEqual({ subscription: true });
    }
  }, 60_000);
});

describe('Firestore subscription store: the items and the pause state, on the emulator', () => {
  it('stores them with the resume time as a timestamp, and keeps the newer state against a repeat and an older fetch', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('subs');
    const store = createFirestoreSubscriptionStore(db, { collection });
    const paused = snap({
      items: [
        { priceId: 'price_test_1', quantity: 3 },
        { priceId: 'price_test_2', quantity: null },
      ],
      pauseCollection: { behavior: 'void', resumesAt: 1_801_300_000 },
    });
    const read = async () => (await db.collection(collection).doc('sub_test_1').get()).data();
    expect(await store.upsert(paused, 2_000)).toBe('written');
    const first = await read();
    expect(first?.['items']).toEqual(paused.items);
    expect((first?.['pauseCollection'] as { resumesAt: Timestamp }).resumesAt.toMillis()).toBe(
      1_801_300_000_000,
    );
    await store.upsert(paused, 2_000);
    expect(await store.upsert(snap({ pauseCollection: null }), 1_000)).toBe('skipped_older');
    expect(await read()).toEqual(first);
  });
});
