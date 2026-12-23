import { Timestamp } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';
import { createSubscriptionClaims } from '../../src/claims/subscription-claims.js';
import { createSubscriptionHandlers } from '../../src/subscriptions/sync.js';
import { createFirestoreSubscriptionStore } from '../../src/subscriptions/firestore-store.js';
import type { SubscriptionSnapshot } from '../../src/subscriptions/types.js';
import { emulatorDb, uniqueCollection } from './support.js';
import { upsert } from '../support/upsert.js';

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
    expect(await upsert(createFirestoreSubscriptionStore(db, { collection }), snap(), 1_000)).toBe(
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

  it('keeps newer state against a write from an earlier revision, and keeps a cancellation', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('subs');
    const store = createFirestoreSubscriptionStore(db, { collection });
    const before = await store.revision('sub_test_1');
    await upsert(store, snap({ status: 'past_due' }), 2_000);
    expect(await store.upsert(snap({ status: 'active' }), 9_000, before)).toBe('conflict');
    expect(await upsert(store, snap({ status: 'canceled' }), 3_000)).toBe('written');
    expect(await upsert(store, snap({ status: 'active' }), 4_000)).toBe('skipped_terminal');
    const stored = (await db.collection(collection).doc('sub_test_1').get()).data();
    expect(stored?.['status']).toBe('canceled');
  });

  it('accepts one of two writes made from the same revision at the same time', async () => {
    const db = emulatorDb();
    for (const time of [1_000, 2_000]) {
      const collection = uniqueCollection('subs');
      const store = createFirestoreSubscriptionStore(db, { collection });
      const revision = await store.revision('sub_test_1');
      const statuses = ['active', 'past_due'];
      const results = await Promise.all(
        statuses.map((status) => store.upsert(snap({ status }), time, revision)),
      );
      expect([...results].sort()).toEqual(['conflict', 'written']);
      const stored = (await db.collection(collection).doc('sub_test_1').get()).data();
      expect(stored?.['status']).toBe(statuses[results.indexOf('written')]);
    }
  });

  it('ends in the newer state when a slow handler with a clock far ahead overlaps a later one', async () => {
    const db = emulatorDb();
    for (const [older, newer] of [
      ['active', 'past_due'],
      ['canceled', 'canceled'],
    ] as const) {
      const collection = uniqueCollection('subs');
      const store = createFirestoreSubscriptionStore(db, { collection });
      let state = { status: older as string, priceIds: ['price_test_old'] };
      let release: () => void = () => undefined;
      let reached: () => void = () => undefined;
      const held = new Promise<void>((resolve) => (release = resolve));
      const waiting = new Promise<void>((resolve) => (reached = resolve));
      let holdNext = false;
      const codes: string[] = [];
      const handlers = (offset: number) =>
        createSubscriptionHandlers({
          erased: false,
          store,
          source: {
            retrieve: async () => {
              const seen = snap(state);
              if (holdNext) {
                holdNext = false;
                reached();
                await held;
              }
              return seen;
            },
          },
          now: () => Date.now() + offset,
          log: (entry) => codes.push(entry.code),
        })['customer.subscription.updated'];
      const event = {
        id: 'evt_test_1',
        type: 'customer.subscription.updated',
        livemode: false,
        data: { object: { id: 'sub_test_1' } },
      };
      const later = handlers(0);
      await later(event);
      holdNext = true;
      const slow = handlers(3_600_000)(event);
      await waiting;
      state = { status: newer, priceIds: ['price_test_new'] };
      await later(event);
      release();
      await slow;
      const stored = (await db.collection(collection).doc('sub_test_1').get()).data();
      expect(stored).toMatchObject({ status: newer, priceIds: ['price_test_new'] });
      expect(codes).toEqual(['written', 'written', 'conflict', 'written']);
    }
  }, 60_000);

  it('stores a trial end as a real timestamp, and null when there is none, and a pause then a resume in order', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('subs');
    const store = createFirestoreSubscriptionStore(db, { collection });
    expect(await upsert(store, snap({ status: 'trialing', trialEnd: 1_800_259_200 }), 1_000)).toBe(
      'written',
    );
    const read = async () => (await db.collection(collection).doc('sub_test_1').get()).data();
    expect((await read())?.['trialEnd']).toBeInstanceOf(Timestamp);
    expect(((await read())?.['trialEnd'] as Timestamp).toMillis()).toBe(1_800_259_200_000);
    expect(await upsert(store, snap({ status: 'paused', trialEnd: null }), 2_000)).toBe('written');
    const paused = await store.revision('sub_test_1');
    expect(await upsert(store, snap({ status: 'active' }), 3_000)).toBe('written');
    expect(await store.upsert(snap({ status: 'paused' }), 3_500, paused)).toBe('conflict');
    expect(await read()).toMatchObject({ status: 'active', trialEnd: null });
  });
});

describe('Firestore subscription store: the subscriptions of one user, on the emulator', () => {
  it('lists the documents of one user only, keeps to the limit and says when there are more', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('subs');
    const store = createFirestoreSubscriptionStore(db, { collection });
    for (const id of ['sub_test_1', 'sub_test_2', 'sub_test_3'])
      await upsert(store, snap({ id, created: 1_700_000_000 }), 1_000);
    await upsert(store, snap({ id: 'sub_test_4', uid: 'user_2' }), 1_000);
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
        let result = await upsert(store, s, at);
        while (result === 'conflict') result = await upsert(store, s, at);
        if (result === 'written') await hook(s);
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
  it('stores them with the resume time as a timestamp, and keeps the newer state against a repeat and an earlier revision', async () => {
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
    const before = await store.revision('sub_test_1');
    expect(await upsert(store, paused, 2_000)).toBe('written');
    const first = await read();
    expect(first?.['items']).toEqual(paused.items);
    expect((first?.['pauseCollection'] as { resumesAt: Timestamp }).resumesAt.toMillis()).toBe(
      1_801_300_000_000,
    );
    await upsert(store, paused, 2_000);
    expect(await store.upsert(snap({ pauseCollection: null }), 9_000, before)).toBe('conflict');
    expect(await read()).toEqual({ ...first, revision: expect.any(String) as unknown });
  });
});

describe('Firestore subscription store: the attention state, on the emulator', () => {
  it('stores the failure time as a timestamp, then null once cleared, and null when absent', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('subs');
    const store = createFirestoreSubscriptionStore(db, { collection });
    const read = async () => (await db.collection(collection).doc('sub_test_1').get()).data();
    await upsert(store, snap(), 1_000);
    expect((await read())?.['requiresAttention']).toBeNull();
    await upsert(
      store,
      snap({
        requiresAttention: {
          reason: 'failed_invoice_finalization',
          invoiceId: 'in_test_1',
          failedAt: 1_801_000_000,
        },
      }),
      2_000,
    );
    const set = (await read())?.['requiresAttention'] as { failedAt: Timestamp };
    expect(set).toMatchObject({ reason: 'failed_invoice_finalization', invoiceId: 'in_test_1' });
    expect(set.failedAt.toMillis()).toBe(1_801_000_000_000);
    await upsert(store, snap({ requiresAttention: null }), 3_000);
    expect((await read())?.['requiresAttention']).toBeNull();
  });
});
