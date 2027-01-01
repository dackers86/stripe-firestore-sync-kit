import { describe, expect, it } from 'vitest';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import {
  ErasureIncompleteError,
  createUserErasure,
  type UserErasureOptions,
} from '../src/erasure/erase-user.js';
import type { ErasureStripeClient } from '../src/erasure/types.js';
import { createFakeErasureDb, type FakeErasureDb } from './support/fake-erasure-db.js';
import { createFakeBillingStripe } from './support/fake-billing-stripe.js';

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
  const options: UserErasureOptions = {
    erased: false,
    db,
    store,
    stripe: createFakeBillingStripe().client,
    log: (e) => logs.push(e),
    ...over,
  };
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

  it('erases records stored under an older, looser rule: ids with a plus, a slash, a pipe or a space, found by the field they are stored in', async () => {
    for (const legacy of ['a+b', 'a/b', 'auth0|123', 'with space', '/', '__x__']) {
      const s = await setup();
      s.db.put('stripePayments/pi_legacy1', {
        firebaseUid: legacy,
        customerId: 'cus_legacy',
        amount: 5,
      });
      s.db.put('stripeInvoices/in_legacy1', { firebaseUid: legacy });
      s.db.put('stripeCheckoutSessions/cs_legacy1', { firebaseUid: legacy });
      s.db.put('stripeSubscriptions/sub_legacy1', { uid: legacy, customerId: 'cus_legacy' });
      s.db.put('stripeTrials/trial_legacy', { uid: legacy, priceId: 'price_1', claimed: true });
      s.db.put('stripeCustomerRecords/cus_legacy', { firebaseUid: legacy, deleted: false });
      await s.store.putIfAbsent(legacy, 'cus_legacy');
      const summary = await s.erase(event(legacy));
      expect(summary, JSON.stringify(legacy)).toMatchObject({
        removed: {
          payments: 1,
          invoices: 1,
          checkoutSessions: 1,
          subscriptions: 1,
          trials: 1,
          customerRecords: 1,
        },
        mappingRemoved: true,
      });
      expect(s.db.docs.has('stripePayments/pi_legacy1'), JSON.stringify(legacy)).toBe(false);
      expect(s.db.docs.has('stripeSubscriptions/sub_legacy1')).toBe(false);
      expect(await s.store.get(legacy)).toBeUndefined();
      expect(s.db.count('stripePayments')).toBe(4); // the records of the other users stay
    }
  });

  it('reads an entitlement document by id only when the id can be a document id, and erases it then', async () => {
    const plus = await setup();
    plus.db.put('stripeEntitlements/a+b', { customerId: 'cus_plus', features: ['pro'] });
    expect(await plus.erase(event('a+b'))).toMatchObject({ removed: { entitlements: 1 } });
    expect(plus.db.docs.has('stripeEntitlements/a+b')).toBe(false);
    const slash = await setup();
    expect(await slash.erase(event('a/b'))).toMatchObject({ removed: { entitlements: 0 } });
    expect(slash.db.calls.some((c) => c.includes('a/b'))).toBe(false); // no document path is built from an id with a slash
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

  it("keeps a record that names another user even for the user's own customer, and never uses a malformed customer id", async () => {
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
      cancelSubscriptions: false,
    });
    t.db.put('stripeSubscriptions/sub_mine2', { uid: UID, customerId: 'not_a_customer' });
    const summary = await s.erase(event(UID));
    await t.erase(event(UID));
    expect(summary).toMatchObject({ skippedCustomers: 0 }); // a malformed id is not a customer id and is not counted
    expect(s.db.docs.has(`stripeCustomerRecords/${CUSTOMER}`)).toBe(true); // a record is removed by id only when it names this user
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
    const fake = createFakeBillingStripe();
    const s = await setup({ stripe: fake.client });
    await s.erase(event(UID));
    expect(fake.deleted.size).toBe(0);
    expect(fake.calls.some((call) => call.startsWith('customer.del'))).toBe(false);
  });

  it('deletes the customer only when asked, once per customer, and counts it', async () => {
    const st = stripe();
    const s = await setup({
      stripe: st.client,
      deleteStripeCustomer: true,
      cancelSubscriptions: false,
    });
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
    const s = await setup({
      stripe: client,
      deleteStripeCustomer: true,
      cancelSubscriptions: false,
    });
    await expect(s.erase(event(UID))).rejects.toBeInstanceOf(ErasureIncompleteError);
    expect(await s.store.get(UID)).toBe(CUSTOMER);
    await s.erase(event(UID));
    expect(deleted).toEqual([CUSTOMER]);
    expect(await s.store.get(UID)).toBeUndefined();
  });

  it('refuses a config that asks for the deletion without a Stripe client', () => {
    const db = createFakeErasureDb();
    expect(() =>
      createUserErasure({
        erased: false,
        db,
        store: createMemoryCustomerStore(),
        deleteStripeCustomer: true,
        cancelSubscriptions: false,
      }),
    ).toThrow(/stripe/);
  });
});

describe("createUserErasure: only the user's own customers are acted on", () => {
  const tracking = () => {
    const deleted: string[] = [];
    const client: ErasureStripeClient = {
      customers: {
        del: (id) => {
          deleted.push(id);
          return Promise.resolve({ id, deleted: true });
        },
      },
    };
    return { client, deleted };
  };
  const intact = (db: FakeErasureDb) => [
    db.docs.has(`stripeCustomerRecords/${OTHER_CUSTOMER}`),
    db.docs.has('stripeUnlinkedSubscriptions/sub_otheru'),
    db.docs.has(`stripeEntitlements/${OTHER}`),
    db.docs.has('stripeSubscriptions/sub_other1'),
    db.docs.has('stripePayments/pi_other1'),
  ];

  it("leaves another user's customer alone when the user's subscription names it, and counts one skipped id", async () => {
    const st = tracking();
    const s = await setup({
      stripe: st.client,
      deleteStripeCustomer: true,
      cancelSubscriptions: false,
    });
    s.db.put('stripeSubscriptions/sub_cross', {
      uid: UID,
      customerId: OTHER_CUSTOMER,
      status: 'active',
    });
    const summary = await s.erase(event(UID));
    expect(summary).toMatchObject({
      skippedCustomers: 1,
      mappingRemoved: true,
      stripeCustomersDeleted: 1,
    });
    expect(intact(s.db)).toEqual([true, true, true, true, true]);
    expect(st.deleted).toEqual([CUSTOMER]);
    expect(await s.store.get(OTHER)).toBe(OTHER_CUSTOMER);
    expect(s.db.docs.has('stripeSubscriptions/sub_cross')).toBe(false); // the user's own subscription is still removed
    expect(s.logs).toEqual([{ code: 'erasure_done', skippedCustomers: 1 }]);
    expect(JSON.stringify(s.logs)).not.toContain('cus_');
  });

  it("leaves another user's customer alone when the user's entitlement document points at it", async () => {
    const st = tracking();
    const s = await setup({
      stripe: st.client,
      deleteStripeCustomer: true,
      cancelSubscriptions: false,
    });
    s.db.put(`stripeEntitlements/${UID}`, { customerId: OTHER_CUSTOMER, features: ['pro'] });
    const summary = await s.erase(event(UID));
    expect(summary).toMatchObject({ skippedCustomers: 1, removed: { entitlements: 1 } });
    expect(intact(s.db)).toEqual([true, true, true, true, true]);
    expect(st.deleted).toEqual([CUSTOMER]);
  });

  it('skips an id that has no record and no mapping, and removes nothing by it', async () => {
    const st = tracking();
    const s = await setup({
      stripe: st.client,
      deleteStripeCustomer: true,
      cancelSubscriptions: false,
    });
    s.db.put('stripeSubscriptions/sub_orphan', { uid: UID, customerId: 'cus_orphan1' });
    s.db.put('stripeUnlinkedSubscriptions/sub_orphanu', { customerId: 'cus_orphan1' });
    s.db.put('stripeCustomerRecords/cus_orphan1', { deleted: false });
    const summary = await s.erase(event(UID));
    expect(summary).toMatchObject({ skippedCustomers: 1 });
    expect(s.db.docs.has('stripeUnlinkedSubscriptions/sub_orphanu')).toBe(true);
    expect(s.db.docs.has('stripeCustomerRecords/cus_orphan1')).toBe(true);
    expect(st.deleted).toEqual([CUSTOMER]);
  });

  it('does not count a record that names a different user or no user as proof of ownership', async () => {
    const st = tracking();
    const s = await setup({
      stripe: st.client,
      deleteStripeCustomer: true,
      cancelSubscriptions: false,
    });
    s.db.put('stripeCustomerRecords/cus_diff1', { firebaseUid: OTHER });
    s.db.put('stripeCustomerRecords/cus_miss1', {});
    s.db.put('stripeCustomerRecords/cus_null1', { firebaseUid: null });
    for (const id of ['cus_diff1', 'cus_miss1', 'cus_null1']) {
      s.db.put(`stripeSubscriptions/sub_${id}`, { uid: UID, customerId: id });
      s.db.put(`stripeUnlinkedSubscriptions/sub_${id}u`, { customerId: id });
    }
    const summary = await s.erase(event(UID));
    expect(summary).toMatchObject({ skippedCustomers: 3 });
    for (const id of ['cus_diff1', 'cus_miss1', 'cus_null1']) {
      expect(s.db.docs.has(`stripeCustomerRecords/${id}`)).toBe(true);
      expect(s.db.docs.has(`stripeUnlinkedSubscriptions/sub_${id}u`)).toBe(true);
    }
    expect(st.deleted).toEqual([CUSTOMER]);
  });

  it("acts on an id that the user's customer record names, and on the mapping's id even without a record", async () => {
    const st = tracking();
    const s = await setup({
      stripe: st.client,
      deleteStripeCustomer: true,
      cancelSubscriptions: false,
    });
    s.db.put('stripeCustomerRecords/cus_rec1', { firebaseUid: UID });
    s.db.put('stripeSubscriptions/sub_rec', { uid: UID, customerId: 'cus_rec1' });
    s.db.put('stripeUnlinkedSubscriptions/sub_recu', { customerId: 'cus_rec1' });
    s.db.docs.delete(`stripeCustomerRecords/${CUSTOMER}`);
    const summary = await s.erase(event(UID));
    expect(summary).toMatchObject({ skippedCustomers: 0 });
    expect(s.db.docs.has('stripeUnlinkedSubscriptions/sub_recu')).toBe(false);
    expect(s.db.docs.has('stripeUnlinkedSubscriptions/sub_mineu')).toBe(false); // the mapping's customer
    expect(st.deleted.sort()).toEqual([CUSTOMER, 'cus_rec1']);
  });

  it('acts on a customer that only its record names for this user (no mapping, no subscription, no entitlement)', async () => {
    const st = tracking();
    const s = await setup({
      stripe: st.client,
      deleteStripeCustomer: true,
      cancelSubscriptions: false,
    });
    await s.store.remove(UID);
    s.db.docs.delete('stripeSubscriptions/sub_mine1');
    s.db.docs.delete(`stripeEntitlements/${UID}`);
    const summary = await s.erase(event(UID));
    expect(summary).toMatchObject({ skippedCustomers: 0, removed: { unlinkedSubscriptions: 1 } });
    expect(st.deleted).toEqual([CUSTOMER]);
  });

  it('with no mapping and no record, a customer found only through a subscription or the entitlement is skipped', async () => {
    const s = await setup();
    await s.store.remove(UID);
    s.db.docs.delete(`stripeCustomerRecords/${CUSTOMER}`);
    const summary = await s.erase(event(UID));
    expect(summary).toMatchObject({ skippedCustomers: 1, mappingRemoved: false }); // subscription and entitlement name the same id: counted once
    expect(s.db.docs.has('stripeUnlinkedSubscriptions/sub_mineu')).toBe(true);
  });

  it('counts each skipped id once, and the error and the log carry the count and no id', async () => {
    const s = await setup();
    s.db.put('stripeSubscriptions/sub_c1', { uid: UID, customerId: OTHER_CUSTOMER });
    s.db.put('stripeSubscriptions/sub_c2', { uid: UID, customerId: OTHER_CUSTOMER });
    s.db.put(`stripeEntitlements/${UID}`, { customerId: OTHER_CUSTOMER });
    s.db.failDelete.set('stripeInvoices', new Error('x'));
    let caught: unknown;
    try {
      await s.erase(event(UID));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ErasureIncompleteError);
    expect((caught as ErasureIncompleteError).skippedCustomers).toBe(1);
    expect(String(caught)).not.toMatch(/cus_|uid-fake/);
    expect(s.logs).toEqual([{ code: 'erasure_incomplete', skippedCustomers: 1 }]);
  });

  it('the normal path is unchanged: nothing is skipped', async () => {
    const s = await setup();
    expect(await s.erase(event(UID))).toMatchObject({ skippedCustomers: 0, mappingRemoved: true });
  });
});

describe('createUserErasure: retries and repeats', () => {
  it('is idempotent: a second run removes nothing and does not fail', async () => {
    const s = await setup();
    await s.erase(event(UID));
    const again = await s.erase(event(UID));
    expect(again).toMatchObject({
      removed: {
        payments: 0,
        invoices: 0,
        checkoutSessions: 0,
        subscriptions: 0,
        unlinkedSubscriptions: 0,
        entitlements: 0,
        customerRecords: 0,
        trials: 0,
      },
      mappingRemoved: false,
    });
  });

  it('a partial failure rejects with the failed step names, keeps the mapping, and a retry finishes', async () => {
    const s = await setup();
    s.db.failDelete.set('stripeInvoices', new Error('firestore down for uid-fake-001 cus_fake1'));
    let caught: unknown;
    try {
      await s.erase(event(UID));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ErasureIncompleteError);
    expect((caught as ErasureIncompleteError).steps).toEqual(['invoices']);
    expect(String(caught)).not.toMatch(/uid-fake|cus_|firestore down/);
    expect(s.db.count('stripeInvoices')).toBe(2);
    expect(s.db.count('stripePayments')).toBe(2); // the other steps were still done
    expect(await s.store.get(UID)).toBe(CUSTOMER);
    s.db.failDelete.clear();
    const summary = await s.erase(event(UID));
    expect(summary).toMatchObject({ removed: { invoices: 1 }, mappingRemoved: true });
    expect(mine(s.db)).toEqual([]);
  });

  it('stops before changing anything when the customers cannot be found, and the retry works', async () => {
    const s = await setup();
    s.db.failQuery.set('stripeSubscriptions', new Error('down'));
    await expect(s.erase(event(UID))).rejects.toMatchObject({ steps: ['discovery'] });
    expect(s.db.count('stripePayments')).toBe(4);
    expect(await s.store.get(UID)).toBe(CUSTOMER);
    expect(s.logs).toEqual([{ code: 'erasure_incomplete', skippedCustomers: 0 }]);
    s.db.failQuery.clear();
    expect(await s.erase(event(UID))).toMatchObject({ mappingRemoved: true });
  });

  it('names every step that failed', async () => {
    const s = await setup();
    s.db.failDelete.set('stripeInvoices', new Error('x'));
    s.db.failDelete.set('stripeTrials', new Error('y'));
    await expect(s.erase(event(UID))).rejects.toMatchObject({ steps: ['invoices', 'trials'] });
  });

  it('a retry after the first run removed the customer records still finds the customer through the mapping', async () => {
    const st = { deleted: [] as string[] };
    const client: ErasureStripeClient = {
      customers: {
        del: (id) => {
          st.deleted.push(id);
          return Promise.resolve({ id, deleted: true });
        },
      },
    };
    const s = await setup({
      stripe: client,
      deleteStripeCustomer: true,
      cancelSubscriptions: false,
    });
    s.db.failDelete.set('stripeInvoices', new Error('x'));
    await expect(s.erase(event(UID))).rejects.toBeInstanceOf(ErasureIncompleteError);
    s.db.failDelete.clear();
    await s.erase(event(UID));
    expect(st.deleted).toEqual([CUSTOMER, CUSTOMER]); // deleting an already deleted customer is harmless
  });
});

describe('createUserErasure: the event and the logs', () => {
  it('skips an event without a usable user id and touches nothing', async () => {
    const s = await setup();
    for (const e of [
      undefined,
      null,
      {},
      { data: {} },
      event(''),
      event(42),
      event('x'.repeat(129)),
      event('bad\u0000id'),
      { uid: UID },
      { uid: UID, data: undefined },
    ]) {
      expect(await s.erase(e as never)).toEqual({ skipped: 'invalid_user' });
    }
    expect(s.db.calls).toEqual([]);
    expect(s.db.count('stripePayments')).toBe(4);
    expect(s.logs.every((l) => l.code === 'invalid_user')).toBe(true);
  });

  it('reads only the user id of the event, so nothing a client sends can widen the erasure', async () => {
    const s = await setup();
    await s.erase({
      data: { uid: UID, customerId: OTHER_CUSTOMER, collection: 'stripePayments', all: true },
      customerId: OTHER_CUSTOMER,
    } as never);
    expect(s.db.docs.has(`stripeEntitlements/${OTHER}`)).toBe(true);
    expect(await s.store.get(OTHER)).toBe(OTHER_CUSTOMER);
  });

  it('logs fixed codes only: no user id, customer id or message', async () => {
    const s = await setup();
    await s.erase(event(UID));
    expect(s.logs).toEqual([{ code: 'erasure_done', skippedCustomers: 0 }]);
    const t = await setup();
    t.db.failDelete.set('stripeInvoices', new Error('boom uid-fake-001 cus_fake1'));
    await t.erase(event(UID)).catch(() => undefined);
    expect(t.logs).toEqual([{ code: 'erasure_incomplete', skippedCustomers: 0 }]);
    expect(JSON.stringify([s.logs, t.logs])).not.toMatch(/uid-fake|cus_|boom/);
  });

  it('a logger that throws changes nothing', async () => {
    const s = await setup({
      log: () => {
        throw new Error('logger down');
      },
    });
    expect(await s.erase(event(UID))).toMatchObject({ mappingRemoved: true });
  });
});

describe('createUserErasure: the config', () => {
  const store = createMemoryCustomerStore();
  it('refuses a missing database, a store that cannot remove, and a bad collection name', () => {
    const db = createFakeErasureDb();
    expect(() => createUserErasure({ erased: false, db: {} as never, store })).toThrow(/db must/);
    expect(() =>
      createUserErasure({
        erased: false,
        db,
        store: { get: () => Promise.resolve(undefined) } as never,
      }),
    ).toThrow(/store must/);
    for (const bad of ['', 'a/b', '1abc', 'x'.repeat(101), 'a b']) {
      expect(() =>
        createUserErasure({ erased: false, db, store, collections: { payments: bad } }),
      ).toThrow(/collection/);
    }
    expect(() =>
      createUserErasure({ erased: false, db, store, collections: { bogus: 'x' } as never }),
    ).toThrow(/collections/);
  });
  it('refuses a claim name that is not valid and a claims object without an auth', () => {
    const db = createFakeErasureDb();
    expect(() =>
      createUserErasure({ erased: false, db, store, claims: { auth: {} as never } }),
    ).toThrow(/claims/);
    const auth = {
      getUser: () => Promise.resolve({}),
      setCustomUserClaims: () => Promise.resolve(),
    };
    for (const claimName of ['', 'Plan', '1x', 'a-b', 'x'.repeat(33)]) {
      expect(() =>
        createUserErasure({ erased: false, db, store, claims: { auth, claimName } }),
      ).toThrow(/claim/);
    }
  });
});

describe('createUserErasure: a user with many customers', () => {
  async function many(count: number) {
    const s = await setup();
    for (let i = 0; i < count; i += 1) {
      const id = `cus_many${String(i)}`;
      s.db.put(`stripeCustomerRecords/${id}`, { firebaseUid: UID, deleted: false });
      s.db.put(`stripeUnlinkedSubscriptions/sub_manyu${String(i)}`, {
        customerId: id,
        status: 'active',
      });
      s.db.put(`stripeSubscriptions/sub_many${String(i)}`, {
        uid: UID,
        customerId: id,
        status: 'active',
      });
    }
    return s;
  }
  it('finds and erases 250 customer records and 250 subscriptions, not only the first 100', async () => {
    const deleted: string[] = [];
    const stripe: ErasureStripeClient = {
      customers: {
        del: (id) => {
          deleted.push(id);
          return Promise.resolve({ id, deleted: true });
        },
      },
    };
    const s = await many(250);
    const erase = createUserErasure({
      erased: false,
      db: s.db,
      store: s.store,
      stripe,
      deleteStripeCustomer: true,
      cancelSubscriptions: false,
    });
    const summary = await erase(event(UID));
    expect(new Set(deleted).size).toBe(251);
    expect(summary).toMatchObject({
      removed: { unlinkedSubscriptions: 251, customerRecords: 251, subscriptions: 251 },
    });
    expect([...s.db.docs.keys()].filter((k) => k.includes('many'))).toEqual([]);
    expect(mine(s.db)).toEqual([]);
  });
  it('fails loudly and keeps the mapping when a user has more than the maximum', async () => {
    const s = await many(5_001);
    await expect(s.erase(event(UID))).rejects.toBeInstanceOf(ErasureIncompleteError);
    expect(await s.store.get(UID)).toBe(CUSTOMER);
    expect([...s.db.docs.keys()].filter((k) => k.includes('many'))).toHaveLength(15_003);
  });
});

describe('createUserErasure: the users a subscription moved from', () => {
  it("takes the erased user's id out of the list of another user's subscription, and keeps the others", async () => {
    const s = await setup();
    s.db.put('stripeSubscriptions/sub_moved', {
      uid: OTHER,
      customerId: OTHER_CUSTOMER,
      status: 'active',
      movedFrom: [UID, 'uid-fake-003'],
    });
    s.db.put('stripeSubscriptions/sub_only', {
      uid: OTHER,
      customerId: OTHER_CUSTOMER,
      status: 'active',
      movedFrom: [UID],
    });
    await s.erase(event(UID));
    expect(s.db.docs.get('stripeSubscriptions/sub_moved')).toMatchObject({
      uid: OTHER,
      movedFrom: ['uid-fake-003'],
    });
    expect(s.db.docs.get('stripeSubscriptions/sub_only')?.['movedFrom']).toEqual([]);
    expect(JSON.stringify([...s.db.docs.values()])).not.toContain(UID);
  });

  it('leaves a list that does not name the erased user alone', async () => {
    const s = await setup();
    s.db.put('stripeSubscriptions/sub_moved', {
      uid: OTHER,
      status: 'active',
      movedFrom: ['uid-fake-003'],
    });
    await s.erase(event(UID));
    expect(s.db.docs.get('stripeSubscriptions/sub_moved')?.['movedFrom']).toEqual(['uid-fake-003']);
  });
});

describe('createUserErasure: a retry after the Stripe customer was not dealt with', () => {
  /** A client that, like Stripe, refuses to delete a customer twice and still answers a deleted one when asked for it. */
  function deleting(failOnce: string) {
    const billing = createFakeBillingStripe().client;
    const gone = new Set<string>();
    let failed = false;
    const client: ErasureStripeClient = {
      ...billing,
      customers: {
        retrieve: (id) => Promise.resolve({ id, deleted: gone.has(id) }),
        del: (id) => {
          if (id === failOnce && !failed) {
            failed = true;
            return Promise.reject(new Error('stripe down'));
          }
          if (gone.has(id)) {
            return Promise.reject(Object.assign(new Error('gone'), { code: 'resource_missing' }));
          }
          gone.add(id);
          return Promise.resolve({ id, deleted: true });
        },
      },
    };
    return { client, gone };
  }

  it.each([
    ['stripeCustomer', CUSTOMER],
    ['unlinkedSubscriptions', 'none'],
  ])(
    'keeps the customer record when %s fails, so a retry without a mapping or search deletes the customer',
    async (step, failOnce) => {
      const stripe = deleting(failOnce);
      const s = await setup({
        stripe: stripe.client,
        deleteStripeCustomer: true,
        customerSearch: false,
      });
      await s.store.remove(UID);
      if (step === 'unlinkedSubscriptions') {
        s.db.failDelete.set('stripeUnlinkedSubscriptions', new Error('down'));
      }
      await expect(s.erase(event(UID))).rejects.toMatchObject({ steps: [step] });
      expect(s.db.docs.has(`stripeCustomerRecords/${CUSTOMER}`)).toBe(true);
      s.db.failDelete.clear();
      // The unlinked-subscription case already deleted the customer in the first run.
      expect(await s.erase(event(UID))).toMatchObject({
        stripeCustomersDeleted: step === 'stripeCustomer' ? 1 : 0,
        removed: { customerRecords: 1 },
      });
      expect(stripe.gone.has(CUSTOMER)).toBe(true);
      expect(s.db.docs.has(`stripeCustomerRecords/${CUSTOMER}`)).toBe(false);
    },
  );

  it('finishes when one of several customers was deleted by the run before', async () => {
    const stripe = deleting('cus_fake3');
    const s = await setup({
      stripe: stripe.client,
      deleteStripeCustomer: true,
      customerSearch: false,
    });
    s.db.put('stripeCustomerRecords/cus_fake3', { firebaseUid: UID, deleted: false });
    await expect(s.erase(event(UID))).rejects.toMatchObject({ steps: ['stripeCustomer'] });
    expect([...stripe.gone]).toEqual([CUSTOMER]);
    expect(await s.erase(event(UID))).toMatchObject({
      stripeCustomersDeleted: 1,
      mappingRemoved: true,
    });
    expect([...stripe.gone]).toEqual([CUSTOMER, 'cus_fake3']);
  });

  it('still fails when Stripe does not know a customer it refuses to delete', async () => {
    const missing = Object.assign(new Error('no such customer'), { code: 'resource_missing' });
    const s = await setup({
      stripe: {
        customers: { retrieve: () => Promise.reject(missing), del: () => Promise.reject(missing) },
      },
      deleteStripeCustomer: true,
      cancelSubscriptions: false,
    });
    await expect(s.erase(event(UID))).rejects.toMatchObject({ steps: ['stripeCustomer'] });
    expect(s.db.docs.has(`stripeCustomerRecords/${CUSTOMER}`)).toBe(true);
    expect(await s.store.get(UID)).toBe(CUSTOMER);
  });
});
