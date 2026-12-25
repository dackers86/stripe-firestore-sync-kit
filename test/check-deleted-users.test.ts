// A user-deleted event that was dropped leaves the user billed: the check finds mappings of users that Auth no longer has, and ends billing only when asked.
import { describe, expect, it } from 'vitest';
import {
  createDeletedUsersCheck,
  createFirestoreCustomerStore,
  createMemoryCustomerStore,
  type AuthUserLookup,
  type CheckDeletedUsersLogEntry,
} from '../src/index.js';
import { createFakeBillingStripe } from './support/fake-billing-stripe.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';

const uidOf = (n: number) => `uid-${String(n).padStart(4, '0')}`;
const customerOf = (n: number) => `cus_${String(n).padStart(4, '0')}`;

/** An Auth that has every user except `gone`; each call is kept. */
function authWith(gone: ReadonlySet<string>, over?: Partial<AuthUserLookup>) {
  const batches: string[][] = [];
  const auth: AuthUserLookup = {
    getUsers(identifiers) {
      batches.push(identifiers.map((i) => i.uid));
      return Promise.resolve({
        users: identifiers.filter((i) => !gone.has(i.uid)),
        notFound: identifiers.filter((i) => gone.has(i.uid)),
      });
    },
    ...over,
  };
  return { auth, batches };
}

describe.each([
  ['memory', () => createMemoryCustomerStore()],
  ['firestore', () => createFirestoreCustomerStore(createFakePaymentDb())],
] as const)('the deleted-users check, in the %s customer store', (_name, makeStore) => {
  async function filled(count: number) {
    const store = makeStore();
    for (let n = 1; n <= count; n += 1) await store.putIfAbsent(uidOf(n), customerOf(n));
    return store;
  }

  it('reports a mapping whose user is gone and ends nothing by default', async () => {
    const store = await filled(3);
    const stripe = createFakeBillingStripe({});
    stripe.add('subscription', 'sub_2', customerOf(2), 'active');
    const { auth } = authWith(new Set([uidOf(2)]));
    const report = await createDeletedUsersCheck({ store, auth, stripe: stripe.client })();
    expect(report).toEqual({ checked: 3, gone: [uidOf(2)], unchecked: 0, ended: 0, failed: 0 });
    expect(stripe.status('sub_2')).toBe('active');
    expect(stripe.calls.filter((c) => /\.(?:cancel|expire) /.test(c))).toEqual([]);
    expect(await store.get(uidOf(2))).toBe(customerOf(2));
  });

  it('with endBilling, ends billing and removes the mapping for the gone users and only for them', async () => {
    const store = await filled(3);
    const stripe = createFakeBillingStripe({});
    stripe.add('subscription', 'sub_1', customerOf(1), 'active');
    stripe.add('subscription', 'sub_2', customerOf(2), 'active');
    stripe.add('subscription', 'sub_3', customerOf(3), 'active');
    const { auth } = authWith(new Set([uidOf(2), uidOf(3)]));
    const report = await createDeletedUsersCheck({
      store,
      auth,
      stripe: stripe.client,
      endBilling: true,
    })();
    expect(report).toMatchObject({ gone: [uidOf(2), uidOf(3)], ended: 2, failed: 0 });
    expect(stripe.status('sub_1')).toBe('active');
    expect(stripe.status('sub_2')).toBe('canceled');
    expect(stripe.status('sub_3')).toBe('canceled');
    expect(await store.get(uidOf(1))).toBe(customerOf(1));
    expect(await store.get(uidOf(2))).toBeUndefined();
    // a repeat has nothing left to do
    expect(
      await createDeletedUsersCheck({ store, auth, stripe: stripe.client, endBilling: true })(),
    ).toMatchObject({ checked: 1, gone: [], ended: 0 });
  });

  it('asks Auth in batches of 100', async () => {
    const store = await filled(250);
    const { auth, batches } = authWith(new Set());
    const report = await createDeletedUsersCheck({ store, auth })();
    expect(batches.map((b) => b.length)).toEqual([100, 100, 50]);
    expect(report.checked).toBe(250);
  });

  it('treats an Auth error as unchecked and ends nothing', async () => {
    const store = await filled(3);
    const stripe = createFakeBillingStripe({});
    stripe.add('subscription', 'sub_1', customerOf(1), 'active');
    const logs: CheckDeletedUsersLogEntry[] = [];
    const { auth } = authWith(new Set(), {
      getUsers: () => Promise.reject(new Error('unavailable')),
    });
    const report = await createDeletedUsersCheck({
      store,
      auth,
      stripe: stripe.client,
      endBilling: true,
      log: (e) => logs.push(e),
    })();
    expect(report).toEqual({ checked: 0, gone: [], unchecked: 3, ended: 0, failed: 0 });
    expect(logs).toEqual([{ code: 'batch_unchecked' }]);
    expect(stripe.status('sub_1')).toBe('active');
    expect(await store.get(uidOf(1))).toBe(customerOf(1));
  });

  it('treats a lookup that takes too long as unchecked', async () => {
    const store = await filled(2);
    const { auth } = authWith(new Set(), { getUsers: () => new Promise(() => undefined) });
    const report = await createDeletedUsersCheck({ store, auth, timeoutMs: 5 })();
    expect(report).toMatchObject({ checked: 0, gone: [], unchecked: 2 });
  });

  it('treats a partial answer as unchecked: only a user named in notFound is gone', async () => {
    const store = await filled(4);
    const stripe = createFakeBillingStripe({});
    for (let n = 1; n <= 4; n += 1)
      stripe.add('subscription', `sub_${String(n)}`, customerOf(n), 'active');
    const { auth } = authWith(new Set(), {
      // user 1 is found, user 2 is not named at all, user 3 is named both ways, user 4 is not found
      getUsers: () =>
        Promise.resolve({
          users: [{ uid: uidOf(1) }, { uid: uidOf(3) }],
          notFound: [{ uid: uidOf(3) }, { uid: uidOf(4) }, { email: 'a@example.com' }],
        }),
    });
    const report = await createDeletedUsersCheck({
      store,
      auth,
      stripe: stripe.client,
      endBilling: true,
    })();
    expect(report).toMatchObject({ checked: 2, gone: [uidOf(4)], unchecked: 2, ended: 1 });
    expect(stripe.status('sub_2')).toBe('active');
    expect(stripe.status('sub_3')).toBe('active');
    expect(stripe.status('sub_4')).toBe('canceled');
  });

  it('keeps the mapping of a gone user whose billing could not be ended, and reports it', async () => {
    const store = await filled(1);
    const stripe = createFakeBillingStripe({});
    stripe.add('subscription', 'sub_1', customerOf(1), 'active');
    const failing = {
      ...stripe.client,
      subscriptions: {
        ...stripe.client.subscriptions,
        cancel: () => Promise.reject(new Error('stripe down')),
      },
    };
    const { auth } = authWith(new Set([uidOf(1)]));
    const report = await createDeletedUsersCheck({
      store,
      auth,
      stripe: failing,
      endBilling: true,
    })();
    expect(report).toMatchObject({ gone: [uidOf(1)], ended: 0, failed: 1 });
    expect(await store.get(uidOf(1))).toBe(customerOf(1));
  });
});

describe('the deleted-users check, set up wrongly', () => {
  it('refuses endBilling without a Stripe client that can end billing', () => {
    const { auth } = authWith(new Set());
    expect(() =>
      createDeletedUsersCheck({ store: createMemoryCustomerStore(), auth, endBilling: true }),
    ).toThrow(TypeError);
  });

  it('refuses a store that cannot list and an Auth without getUsers', () => {
    const { auth } = authWith(new Set());
    expect(() => createDeletedUsersCheck({ store: {} as never, auth })).toThrow(/listMappings/);
    expect(() =>
      createDeletedUsersCheck({ store: createMemoryCustomerStore(), auth: {} as never }),
    ).toThrow(/getUsers/);
  });
});
