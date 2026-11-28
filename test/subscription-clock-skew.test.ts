// Two function instances order their writes by the fetch time each reads from its own clock. These tests show what that does when the clocks
// differ, and the repair that docs/operations.md describes.
import { describe, expect, it } from 'vitest';
import * as kit from '../src/index.js';
import type { SubscriptionStore } from '../src/subscriptions/types.js';
import { createFakeFirestore } from './support/fake-firestore.js';

const ID = 'sub_test_1';
const AHEAD_MS = 5_000;

/** One subscription at a pretend Stripe, one store, and instances whose clocks differ from the real time by a given offset. */
function world(store: SubscriptionStore) {
  const stripe = { status: 'active' };
  const real = { ms: 1_800_000_000_000 };
  const instance = (offsetMs: number) => {
    const codes: string[] = [];
    const written: string[] = [];
    const handlers = kit.createSubscriptionHandlers({
      erased: false,
      store,
      source: {
        retrieve: (id) =>
          Promise.resolve({
            id,
            customerId: 'cus_test_1',
            uid: 'user_1',
            status: stripe.status,
            priceIds: ['price_test_1'],
            currentPeriodEnd: null,
            cancelAtPeriodEnd: false,
            livemode: false,
          }),
      },
      now: () => real.ms + offsetMs,
      log: (entry) => codes.push(entry.code),
      afterWrite: (subscription) => {
        written.push(subscription.status);
        return Promise.resolve();
      },
    });
    // the call of docs/operations.md: only the subscription id is read from the event
    const handle = () =>
      handlers['customer.subscription.updated']({
        id: 'evt_repair',
        type: 'customer.subscription.updated',
        livemode: false,
        data: { object: { id: ID } },
      });
    return { handle, codes, written };
  };
  return { stripe, real, instance };
}

const stores: [string, () => { store: SubscriptionStore; status: () => unknown }][] = [
  [
    'memory',
    () => {
      const store = kit.createMemorySubscriptionStore();
      return { store, status: () => store.get(ID)?.status };
    },
  ],
  [
    'Firestore',
    () => {
      const db = createFakeFirestore();
      return {
        store: kit.createFirestoreSubscriptionStore(db),
        status: () => db.docs.get(`stripeSubscriptions/${ID}`)?.['status'],
      };
    },
  ],
];

describe.each(stores)('instance clocks that differ (%s store)', (_, make) => {
  it('leaves the older state stored when the later fetch carries the earlier time, also for a cancellation', async () => {
    for (const later of ['past_due', 'canceled']) {
      const { store, status } = make();
      const w = world(store);
      await w.instance(AHEAD_MS).handle();
      w.stripe.status = later;
      w.real.ms += 1_000; // less than the difference between the clocks
      const behind = w.instance(0);
      await behind.handle();
      expect(behind.codes).toEqual(['skipped_older']);
      expect(behind.written).toEqual([]);
      expect(status()).toBe('active');
    }
  });

  it('writes the later state when the clocks agree', async () => {
    const { store, status } = make();
    const w = world(store);
    await w.instance(0).handle();
    w.stripe.status = 'canceled';
    w.real.ms += 1_000;
    await w.instance(0).handle();
    expect(status()).toBe('canceled');
  });

  it('is repaired by handling the id again once the clock is past the stored time, which also runs the hook', async () => {
    const { store, status } = make();
    const w = world(store);
    await w.instance(AHEAD_MS).handle();
    w.stripe.status = 'canceled';
    const repair = w.instance(0);
    w.real.ms += AHEAD_MS - 1;
    await repair.handle();
    expect(status()).toBe('active');
    w.real.ms += 2;
    await repair.handle();
    expect(repair.codes).toEqual(['skipped_older', 'written']);
    expect(repair.written).toEqual(['canceled']);
    expect(status()).toBe('canceled');
  });
});
