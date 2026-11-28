// A subscription write is accepted only when the record has not changed since just before the fetch (see src/subscriptions/order.ts).
import { describe, expect, it } from 'vitest';
import * as kit from '../src/index.js';
import { decideWrite, NO_RECORD, revisionOf } from '../src/subscriptions/order.js';
import type { SubscriptionSnapshot, SubscriptionStore } from '../src/subscriptions/types.js';
import { createFakeFirestore } from './support/fake-firestore.js';
import { upsert } from './support/upsert.js';

const ID = 'sub_test_1';
const snap = (
  over: Partial<SubscriptionSnapshot> = {},
): SubscriptionSnapshot & { uid: string } => ({
  id: ID,
  customerId: 'cus_test_1',
  status: 'active',
  priceIds: ['price_test_1'],
  currentPeriodEnd: null,
  cancelAtPeriodEnd: false,
  livemode: false,
  ...over,
  uid: 'user_1',
});

describe('decideWrite', () => {
  const at = (status: string, revision = 'r1') => ({ status, revision });

  it('writes only on the revision that is stored, also for a record that is not there', () => {
    expect(decideWrite(undefined, { status: 'active' }, NO_RECORD)).toBe('written');
    expect(decideWrite(undefined, { status: 'active' }, 'r1')).toBe('conflict');
    expect(decideWrite(undefined, { status: 'canceled' }, 'r1')).toBe('conflict');
    expect(decideWrite(at('active'), { status: 'past_due' }, 'r1')).toBe('written');
    expect(decideWrite(at('active'), { status: 'past_due' }, 'r0')).toBe('conflict');
    expect(decideWrite(at('active'), { status: 'past_due' }, NO_RECORD)).toBe('conflict');
  });

  it('writes a cancellation over a record that is not canceled, whatever the revision', () => {
    expect(decideWrite(at('active'), { status: 'canceled' }, 'r0')).toBe('written');
    expect(decideWrite(at('active'), { status: 'canceled' }, NO_RECORD)).toBe('written');
  });

  it('lets the revision decide between two canceled states, and never leaves canceled', () => {
    expect(decideWrite(at('canceled'), { status: 'canceled' }, 'r1')).toBe('written');
    expect(decideWrite(at('canceled'), { status: 'canceled' }, 'r0')).toBe('conflict');
    expect(decideWrite(at('canceled'), { status: 'active' }, 'r1')).toBe('skipped_terminal');
    expect(decideWrite(at('canceled'), { status: 'active' }, 'r0')).toBe('skipped_terminal');
  });

  it('builds the revision of a record from its mark and its fetch time, so that a write of an earlier version is seen too', () => {
    expect(revisionOf(undefined, 0)).not.toBe(NO_RECORD);
    expect(revisionOf('a', 1)).not.toBe(revisionOf('b', 1));
    expect(revisionOf('a', 1)).not.toBe(revisionOf('a', 2));
    expect(revisionOf(undefined, 1)).not.toBe(revisionOf(undefined, 2));
    expect(revisionOf(7, 1)).toBe(revisionOf(undefined, 1));
  });
});

const stores: [string, () => { store: SubscriptionStore; read: () => Record<string, unknown> }][] =
  [
    [
      'memory',
      () => {
        const store = kit.createMemorySubscriptionStore();
        return { store, read: () => ({ ...store.get(ID) }) };
      },
    ],
    [
      'Firestore',
      () => {
        const db = createFakeFirestore();
        return {
          store: kit.createFirestoreSubscriptionStore(db),
          read: () => ({ ...db.docs.get(`stripeSubscriptions/${ID}`) }),
        };
      },
    ],
  ];

describe.each(stores)('the revision of a record (%s store)', (_, make) => {
  it('changes with every write and refuses a write made from an earlier one', async () => {
    const { store, read } = make();
    const first = await store.revision(ID);
    expect(first).toBe(NO_RECORD);
    expect(await store.upsert(snap(), 5, first)).toBe('written');
    const second = await store.revision(ID);
    expect(await store.upsert(snap(), 5, second)).toBe('written'); // the same state and time again
    expect(await store.revision(ID)).not.toBe(second);
    expect(await store.upsert(snap({ status: 'past_due' }), 9, second)).toBe('conflict');
    expect(read()['status']).toBe('active');
  });

  it('keeps the later fields of a canceled subscription against a fetch made before them', async () => {
    const { store, read } = make();
    await upsert(store, snap({ status: 'canceled', priceIds: ['price_old'] }), 1);
    const before = await store.revision(ID);
    await upsert(store, snap({ status: 'canceled', priceIds: ['price_new'] }), 2);
    expect(
      await store.upsert(snap({ status: 'canceled', priceIds: ['price_old'] }), 99, before),
    ).toBe('conflict');
    expect(read()['priceIds']).toEqual(['price_new']);
  });
});

describe.each(stores)('handlers that overlap (%s store)', (_, make) => {
  /** A source whose next answer can be held back after it has read the state, as a slow answer from Stripe is. */
  function world(offsets: number[]) {
    const { store, read } = make();
    const stripe = { status: 'active', price: 'price_test_1', fetches: 0 };
    let hold: Promise<void> | undefined;
    let held: () => void = () => undefined;
    let release: () => void = () => undefined;
    const codes: string[] = [];
    const handlers = offsets.map((offset) =>
      kit.createSubscriptionHandlers({
        erased: false,
        store,
        source: {
          retrieve: async () => {
            stripe.fetches += 1;
            const seen = snap({ status: stripe.status, priceIds: [stripe.price] });
            const wait = hold;
            hold = undefined;
            if (wait !== undefined) {
              held();
              await wait;
            }
            return seen;
          },
        },
        now: () => 1_800_000_000_000 + offset,
        log: (entry) => codes.push(entry.code),
      }),
    );
    const handle = (index: number) =>
      handlers[index]?.['customer.subscription.updated']({
        id: 'evt_test_1',
        type: 'customer.subscription.updated',
        livemode: false,
        data: { object: { id: ID } },
      });
    const holdNext = () => {
      hold = new Promise((resolve) => (release = resolve));
      return {
        reached: new Promise<void>((resolve) => (held = resolve)),
        release: () => {
          release();
        },
      };
    };
    return { stripe, handle, holdNext, codes, read };
  }

  it.each([
    ['active', 'past_due'],
    ['past_due', 'active'],
    ['canceled', 'canceled'],
  ])('ends in the newer state when a fetch of %s is written after a fetch of %s', async (a, b) => {
    // the slow instance's clock is far ahead, so its fetch time is the later one
    const w = world([60_000, 0]);
    w.stripe.status = a;
    await w.handle(1); // there is a record already
    const slow = w.holdNext();
    const first = w.handle(0);
    await slow.reached;
    w.stripe.status = b;
    w.stripe.price = 'price_test_new';
    await w.handle(1);
    slow.release();
    await first;
    expect(w.read()).toMatchObject({ status: b, priceIds: ['price_test_new'] });
    expect(w.codes).toEqual(['written', 'written', 'conflict', 'written']);
    expect(w.stripe.fetches).toBe(4);
  });

  it('ends in the newer state for two clocks that differ, with no wait', async () => {
    const w = world([5_000, 0]);
    await w.handle(0);
    w.stripe.status = 'canceled';
    await w.handle(1);
    expect(w.read()).toMatchObject({ status: 'canceled' });
    expect(w.codes).toEqual(['written', 'written']);
  });
});

describe('createSubscriptionHandlers', () => {
  it('refuses a store without the revision, which would keep the older order', () => {
    const store = { upsert: () => Promise.resolve('written'), listForUser: () => undefined };
    expect(() =>
      kit.createSubscriptionHandlers({
        erased: false,
        store: store as never,
        source: { retrieve: () => Promise.resolve(null) },
      }),
    ).toThrow('store must provide revision and upsert');
  });
});
