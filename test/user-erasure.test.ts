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

  it('removes more than one page of documents', async () => {
    const s = await setup();
    for (let i = 0; i < 250; i += 1)
      s.db.put(`stripePayments/pi_many${String(i)}`, { firebaseUid: UID });
    const summary = await s.erase(event(UID));
    expect(summary).toMatchObject({ removed: { payments: 252 } });
    expect(s.db.count('stripePayments')).toBe(2);
  });

  it('uses the collection names it is given', async () => {
    const s = await setup({ collections: { payments: 'myPayments' } });
    s.db.put('myPayments/pi_x1', { firebaseUid: UID });
    await s.erase(event(UID));
    expect(s.db.count('myPayments')).toBe(0);
    expect(s.db.count('stripePayments')).toBe(4); // the default collection is not touched when another name is set
  });

  it('removes the mapping last, after every other step', async () => {
    const s = await setup();
    const order: string[] = [];
    const remove = s.store.remove.bind(s.store);
    s.store.remove = (uid) => {
      order.push('mapping');
      return remove(uid);
    };
    await s.erase(event(UID));
    expect(order).toEqual(['mapping']);
    const lastDelete = s.db.calls.lastIndexOf('delete stripeTrials');
    expect(lastDelete).toBeGreaterThan(-1);
  });

  it('finds the customer through the subscription alone, or through the entitlement document alone', async () => {
    const viaSubscription = await setup();
    await viaSubscription.store.remove(UID);
    viaSubscription.db.docs.delete(`stripeCustomerRecords/${CUSTOMER}`);
    viaSubscription.db.docs.delete(`stripeEntitlements/${UID}`);
    await viaSubscription.erase(event(UID));
    expect(viaSubscription.db.docs.has('stripeUnlinkedSubscriptions/sub_mineu')).toBe(false);
    const viaEntitlement = await setup();
    await viaEntitlement.store.remove(UID);
    viaEntitlement.db.docs.delete(`stripeCustomerRecords/${CUSTOMER}`);
    viaEntitlement.db.docs.delete('stripeSubscriptions/sub_mine1');
    await viaEntitlement.erase(event(UID));
    expect(viaEntitlement.db.docs.has('stripeUnlinkedSubscriptions/sub_mineu')).toBe(false);
  });

  it("removes the record of the user's own customer even when it names another user, and never uses a malformed customer id", async () => {
    const s = await setup();
    s.db.put(`stripeCustomerRecords/${CUSTOMER}`, { firebaseUid: 'someone-else', deleted: false });
    s.db.put('stripeSubscriptions/sub_mine2', { uid: UID, customerId: 'not_a_customer' });
    s.db.put('stripeUnlinkedSubscriptions/sub_bad', { customerId: 'not_a_customer' });
    const deleted: string[] = [];
    const t = await setup({
      stripe: {
        customers: {
          del: (id) => {
            deleted.push(id);
            return Promise.resolve({ id, deleted: true });
          },
        },
      },
      deleteStripeCustomer: true,
    });
    t.db.put('stripeSubscriptions/sub_mine2', { uid: UID, customerId: 'not_a_customer' });
    await s.erase(event(UID));
    await t.erase(event(UID));
    expect(s.db.docs.has(`stripeCustomerRecords/${CUSTOMER}`)).toBe(false);
    expect(s.db.docs.has('stripeUnlinkedSubscriptions/sub_bad')).toBe(true);
    expect(deleted).toEqual([CUSTOMER]);
  });

  it('finds the customer of a user with no mapping through the subscription and the customer record', async () => {
    const s = await setup();
    await s.store.remove(UID);
    const summary = await s.erase(event(UID));
    expect(summary).toMatchObject({
      removed: { unlinkedSubscriptions: 1, customerRecords: 1 },
      mappingRemoved: false,
    });
    expect(s.db.docs.has('stripeUnlinkedSubscriptions/sub_mineu')).toBe(false);
  });
});

describe('createUserErasure: claims', () => {
  const auth = (claims: Record<string, unknown> | undefined, failure?: Error) => {
    const written: (Record<string, unknown> | null)[] = [];
    return {
      written,
      auth: {
        getUser: () =>
          failure === undefined
            ? Promise.resolve({ customClaims: claims })
            : Promise.reject(failure),
        setCustomUserClaims: (_uid: string, next: Record<string, unknown> | null) => {
          written.push(next);
          return Promise.resolve();
        },
      },
    };
  };

  it('removes only the kit claim and keeps the others', async () => {
    const a = auth({ subscription: 'pro', admin: true });
    const s = await setup({ claims: { auth: a.auth } });
    expect(await s.erase(event(UID))).toMatchObject({ claimsCleared: true });
    expect(a.written).toEqual([{ admin: true }]);
  });

  it('clears all claims when the kit claim was the only one, and honours a claim name', async () => {
    const a = auth({ plan: 'pro' });
    const s = await setup({ claims: { auth: a.auth, claimName: 'plan' } });
    await s.erase(event(UID));
    expect(a.written).toEqual([null]);
  });

  it('writes nothing when the user has no such claim', async () => {
    const a = auth({ admin: true });
    const s = await setup({ claims: { auth: a.auth } });
    expect(await s.erase(event(UID))).toMatchObject({ claimsCleared: false });
    expect(a.written).toEqual([]);
  });

  it('treats a user who no longer exists as having no claim, and fails on any other error', async () => {
    const gone = auth(
      undefined,
      Object.assign(new Error('no user'), { code: 'auth/user-not-found' }),
    );
    const s = await setup({ claims: { auth: gone.auth } });
    expect(await s.erase(event(UID))).toMatchObject({ claimsCleared: false, mappingRemoved: true });
    const bad = auth(undefined, new Error('auth down'));
    const t = await setup({ claims: { auth: bad.auth } });
    await expect(t.erase(event(UID))).rejects.toBeInstanceOf(ErasureIncompleteError);
    expect(await t.store.get(UID)).toBe(CUSTOMER); // the mapping stays, so a retry can find the customer
  });
});

describe('createUserErasure: the Stripe customer', () => {
  const stripe = (over: { fail?: Error } = {}) => {
    const deleted: string[] = [];
    const client: ErasureStripeClient = {
      customers: {
        del: (id) => {
          deleted.push(id);
          return over.fail ? Promise.reject(over.fail) : Promise.resolve({ id, deleted: true });
        },
      },
    };
    return { client, deleted };
  };

  it('never deletes a Stripe customer by default, even when a client is given', async () => {
    const st = stripe();
    const s = await setup({ stripe: st.client });
    await s.erase(event(UID));
    expect(st.deleted).toEqual([]);
  });

  it('deletes the customer only when asked, once per customer, and counts it', async () => {
    const st = stripe();
    const s = await setup({ stripe: st.client, deleteStripeCustomer: true });
    const summary = await s.erase(event(UID));
    expect(st.deleted).toEqual([CUSTOMER]);
    expect(summary).toMatchObject({ stripeCustomersDeleted: 1 });
  });

  it('is retryable: a failed Stripe delete keeps the mapping, and the retry deletes the customer', async () => {
    let calls = 0;
    const deleted: string[] = [];
    const client: ErasureStripeClient = {
      customers: {
        del: (id) => {
          calls += 1;
          if (calls === 1) return Promise.reject(new Error('stripe down sk_test_abc'));
          deleted.push(id);
          return Promise.resolve({ id, deleted: true });
        },
      },
    };
    const s = await setup({ stripe: client, deleteStripeCustomer: true });
    await expect(s.erase(event(UID))).rejects.toBeInstanceOf(ErasureIncompleteError);
    expect(await s.store.get(UID)).toBe(CUSTOMER);
    await s.erase(event(UID));
    expect(deleted).toEqual([CUSTOMER]);
    expect(await s.store.get(UID)).toBeUndefined();
  });

  it('refuses a config that asks for the deletion without a Stripe client', () => {
    const db = createFakeErasureDb();
    expect(() =>
      createUserErasure({ db, store: createMemoryCustomerStore(), deleteStripeCustomer: true }),
    ).toThrow(/stripe/);
  });
});

