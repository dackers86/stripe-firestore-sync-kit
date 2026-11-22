import { describe, expect, it } from 'vitest';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import {
  ErasureIncompleteError,
  createUserErasure,
  type UserErasureOptions,
} from '../src/erasure/erase-user.js';
import type { ErasureStripeClient } from '../src/erasure/types.js';
import { createFakeErasureDb, type FakeErasureDb } from './support/fake-erasure-db.js';

const UID = 'uid-fake-001';
const OTHER = 'uid-fake-002';
const CUSTOMER = 'cus_fake1';
const OTHER_CUSTOMER = 'cus_fake2';

/** One user's documents in every collection, and the same kinds for another user that must stay. */
async function setup(over: Partial<UserErasureOptions> = {}) {
  const db = createFakeErasureDb();
  const store = createMemoryCustomerStore();
  await store.putIfAbsent(UID, CUSTOMER);
  await store.putIfAbsent(OTHER, OTHER_CUSTOMER);
  for (const [who, customer] of [
    [UID, CUSTOMER],
    [OTHER, OTHER_CUSTOMER],
  ] as const) {
    const tag = who === UID ? 'mine' : 'other';
    db.put(`stripePayments/pi_${tag}1`, { firebaseUid: who, customerId: customer, amount: 100 });
    db.put(`stripePayments/pi_${tag}2`, { firebaseUid: who, customerId: customer, amount: 200 });
    db.put(`stripeInvoices/in_${tag}1`, { firebaseUid: who, customerId: customer });
    db.put(`stripeCheckoutSessions/cs_${tag}1`, { firebaseUid: who });
    db.put(`stripeSubscriptions/sub_${tag}1`, { uid: who, customerId: customer, status: 'active' });
    db.put(`stripeUnlinkedSubscriptions/sub_${tag}u`, { customerId: customer, status: 'active' });
    db.put(`stripeEntitlements/${who}`, { customerId: customer, features: ['pro'] });
    db.put(`stripeCustomerRecords/${customer}`, { firebaseUid: who, deleted: false });
    db.put(`stripeTrials/trial_${tag}`, { uid: who, priceId: 'price_1', claimed: true });
  }
  const logs: { code: string }[] = [];
  const options: UserErasureOptions = { db, store, log: (e) => logs.push(e), ...over };
  return { db, store, logs, erase: createUserErasure(options) };
}

const event = (uid: unknown) => ({ data: { uid } });
const mine = (db: FakeErasureDb) =>
  [...db.docs.keys()].filter(
    (k) => !k.includes('other') && !k.endsWith(OTHER) && !k.endsWith(OTHER_CUSTOMER),
  );

describe('createUserErasure: what it removes', () => {
  it("removes the user's records in every collection, and only that user's", async () => {
    const s = await setup();
    const summary = await s.erase(event(UID));
    expect(summary).toMatchObject({
      removed: {
        payments: 2,
        invoices: 1,
        checkoutSessions: 1,
        subscriptions: 1,
        unlinkedSubscriptions: 1,
        entitlements: 1,
        customerRecords: 1,
        trials: 1,
      },
      mappingRemoved: true,
      claimsCleared: false,
      stripeCustomersDeleted: 0,
    });
    expect(mine(s.db)).toEqual([]);
    // The other user is untouched in every collection, mapping included.
    expect(s.db.count('stripePayments')).toBe(2);
    expect(s.db.docs.has(`stripeEntitlements/${OTHER}`)).toBe(true);
    expect(s.db.docs.has(`stripeCustomerRecords/${OTHER_CUSTOMER}`)).toBe(true);
    expect(s.db.docs.has('stripeUnlinkedSubscriptions/sub_otheru')).toBe(true);
    expect(await s.store.get(OTHER)).toBe(OTHER_CUSTOMER);
    expect(await s.store.get(UID)).toBeUndefined();
  });

});
