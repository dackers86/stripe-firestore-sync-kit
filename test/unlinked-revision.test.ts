// Handlers that overlap while a subscription has no user, and while its user appears.
import { describe, expect, it } from 'vitest';
import { createSubscriptionHandlers } from '../src/subscriptions/sync.js';
import type { SubscriptionSnapshot } from '../src/subscriptions/types.js';
import { createFirestoreUnlinkedStore } from '../src/subscriptions/unlinked-firestore-store.js';
import { createMemoryUnlinkedStore } from '../src/subscriptions/unlinked-memory-store.js';
import type { UnlinkedStore } from '../src/subscriptions/unlinked-types.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';
import { setup, snap, subEvent } from './support/unlinked-setup.js';

const stores: [string, () => UnlinkedStore][] = [
  ['memory', () => createMemoryUnlinkedStore()],
  ['Firestore (fake)', () => createFirestoreUnlinkedStore(createFakePaymentDb())],
];

describe.each(stores)('overlapping handlers (%s unlinked store)', (_, make) => {
  /** The first fetch is held on its way back with what it read; `during` runs before it arrives. */
  function world(first: Partial<SubscriptionSnapshot>) {
    const t = setup();
    const unlinked = make();
    let state = snap(first);
    let during: (() => Promise<unknown>) | undefined;
    let offset = 0;
    const handlers = (clockOffset: number) =>
      createSubscriptionHandlers({
        ...t.options,
        unlinked,
        now: () => 1_000_000 + clockOffset + (offset += 1),
        source: {
          retrieve: async () => {
            const seen = state;
            const run = during;
            during = undefined;
            await run?.();
            return seen;
          },
        },
      })['customer.subscription.updated'];
    return {
      t,
      unlinked,
      // the slow instance's clock is an hour ahead
      slow: () => handlers(3_600_000)(subEvent()),
      quick: () => handlers(0)(subEvent()),
      change: (over: Partial<SubscriptionSnapshot>) => (state = snap(over)),
      during: (run: () => Promise<unknown>) => (during = run),
      kept: async () => (await unlinked.list(5)).records,
    };
  }

  it.each([
    ['active', 'past_due'],
    ['canceled', 'canceled'],
  ])('keeps the newer unlinked state when %s is overtaken by %s', async (older, newer) => {
    const w = world({ status: older });
    await w.quick();
    w.during(async () => {
      w.change({ status: newer, priceIds: ['price_test_new'] });
      await w.quick();
    });
    await w.slow();
    expect(await w.kept()).toMatchObject([{ status: newer, priceIds: ['price_test_new'] }]);
    expect(w.t.logs.map((l) => l.code)).toEqual(['no_uid', 'no_uid', 'conflict', 'no_uid']);
  });

  it('leaves no unlinked record when the user appears during a fetch that saw none, also with no record before', async () => {
    for (const recorded of [false, true]) {
      const w = world({});
      if (recorded) await w.quick();
      w.during(async () => {
        w.change({ uid: 'user_1' });
        await w.quick();
      });
      await w.slow();
      expect(await w.kept(), String(recorded)).toEqual([]);
      expect(w.t.store.get('sub_test_1')?.uid).toBe('user_1');
    }
  });
});

describe('createSubscriptionHandlers with an unlinked store', () => {
  it('refuses one without the revision', () => {
    const t = setup();
    expect(() =>
      createSubscriptionHandlers({
        ...t.options,
        unlinked: { ...t.unlinked, revision: undefined } as never,
      }),
    ).toThrow('unlinked must provide revision');
  });
});
