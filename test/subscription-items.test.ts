import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createFirestoreSubscriptionStore } from '../src/subscriptions/firestore-store.js';
import { createMemorySubscriptionStore } from '../src/subscriptions/memory-store.js';
import { toSnapshot, type RetrievedSubscription } from '../src/subscriptions/stripe-source.js';
import { createFakeFirestore } from './support/fake-firestore.js';

const FIXTURE = JSON.parse(
  readFileSync(
    new URL('./fixtures/synthetic/subscription-with-items-and-pause.json', import.meta.url),
    'utf8',
  ),
) as { synthetic: string; subscription: RetrievedSubscription };
const SUB = FIXTURE.subscription;
const ITEMS = [
  { priceId: 'price_test_seat', quantity: 3 },
  { priceId: 'price_test_metered', quantity: null },
];

const snapshotOf = (over: Partial<RetrievedSubscription> = {}) => {
  const snapshot = toSnapshot({ ...SUB, ...over });
  return { ...snapshot, uid: 'user_1' };
};

describe('the items and the pause state of a fetched subscription', () => {
  it('is a synthetic subscription object', () => {
    expect(FIXTURE.synthetic).toContain('made up');
  });

  it('keeps the price id and quantity of each item, with no quantity read as null', () => {
    expect(snapshotOf().items).toEqual(ITEMS);
    expect(snapshotOf().priceIds).toEqual(['price_test_seat', 'price_test_metered']);
  });

  it('keeps the pause of payment collection with its behaviour and resume time', () => {
    expect(snapshotOf().pauseCollection).toEqual({
      behavior: 'keep_as_draft',
      resumesAt: 1_801_300_000,
    });
    expect(
      snapshotOf({ pause_collection: { behavior: 'void', resumes_at: null } }).pauseCollection,
    ).toEqual({ behavior: 'void', resumesAt: null });
    expect(snapshotOf({ pause_collection: null }).pauseCollection).toBeNull();
  });

  it('reads an absent pause as none, and leaves out an item with no price', () => {
    const without = structuredClone(SUB) as { pause_collection?: unknown } & RetrievedSubscription;
    delete without.pause_collection;
    expect(toSnapshot(without).pauseCollection).toBeNull();
    expect(
      snapshotOf({ items: { data: [{ current_period_end: 1, price: null, quantity: 2 }] } }).items,
    ).toEqual([]);
  });

  it('keeps no value that is not a whole number of at least 0, or not a plain behaviour word', () => {
    for (const quantity of [-1, 1.5, '3']) {
      const items = {
        data: [{ current_period_end: 1, price: { id: 'price_test_seat' }, quantity }],
      };
      expect(snapshotOf({ items: items as never }).items).toEqual([
        { priceId: 'price_test_seat', quantity: null },
      ]);
    }
    expect(
      snapshotOf({ pause_collection: { behavior: 'Not a word', resumes_at: null } })
        .pauseCollection,
    ).toBeNull();
  });
});

describe.each(['memory', 'firestore'] as const)('the %s subscription store', (kind) => {
  function make() {
    const db = createFakeFirestore();
    const memory = createMemorySubscriptionStore();
    const store = kind === 'memory' ? memory : createFirestoreSubscriptionStore(db);
    const stored = () =>
      (kind === 'memory' ? memory.get(SUB.id) : db.docs.get(`stripeSubscriptions/${SUB.id}`)) as
        Record<string, unknown> | undefined;
    return { store, stored };
  }
  it('stores the items and the pause, and no field from outside the listed ones', async () => {
    const t = make();
    await t.store.upsert(snapshotOf(), 1_000);
    expect(t.stored()).toMatchObject({
      items: ITEMS,
      pauseCollection: { behavior: 'keep_as_draft', resumesAt: new Date(1_801_300_000_000) },
    });
    expect(Object.keys(t.stored() ?? {}).sort()).toEqual(
      [
        'uid',
        'customerId',
        'status',
        'priceIds',
        'items',
        'pauseCollection',
        'currentPeriodEnd',
        'cancelAtPeriodEnd',
        'trialEnd',
        'created',
        kind === 'memory' ? 'syncedAtMs' : 'syncedAt',
      ].sort(),
    );
    expect(JSON.stringify(t.stored())).not.toContain('not-stored');
    expect(JSON.stringify(t.stored())).not.toContain('not_stored');
  });

  it('leaves the newer state in place for a repeat and for an older delivery', async () => {
    const t = make();
    const resumed = snapshotOf({ pause_collection: null });
    await t.store.upsert(resumed, 2_000);
    const once = { ...t.stored() };
    await t.store.upsert(resumed, 2_000);
    expect(t.stored()).toEqual(once);
    expect(await t.store.upsert(snapshotOf(), 1_000)).toBe('skipped_older');
    expect(t.stored()).toEqual(once);
    expect(t.stored()?.['pauseCollection']).toBeNull();
  });
});
