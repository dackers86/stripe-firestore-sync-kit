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
    expect(report).toEqual({
      checked: 3,
      gone: [uidOf(2)],
      unchecked: 0,
      ended: 0,
      erased: 0,
      changed: 0,
      failed: 0,
      endedUsers: [],
      erasedUsers: [],
      failedUsers: [],
      skippedCustomers: 0,
      stopped: null,
      next: null,
    });
    expect(stripe.status('sub_2')).toBe('active');
    expect(stripe.calls.filter((c) => /\.(?:cancel|expire) /.test(c))).toEqual([]);
    expect(await store.get(uidOf(2))).toBe(customerOf(2));
  });

  it('with a reviewed list, ends billing and removes the mapping for the gone users on the list and only for them', async () => {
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
      endBilling: [uidOf(2), uidOf(3)],
    })();
    expect(report).toMatchObject({ gone: [uidOf(2), uidOf(3)], ended: 2, failed: 0 });
    expect(stripe.status('sub_1')).toBe('active');
    expect(stripe.status('sub_2')).toBe('canceled');
    expect(stripe.status('sub_3')).toBe('canceled');
    expect(await store.get(uidOf(1))).toBe(customerOf(1));
    expect(await store.get(uidOf(2))).toBeUndefined();
    // a repeat has nothing left to do
    expect(
      await createDeletedUsersCheck({
        store,
        auth,
        stripe: stripe.client,
        endBilling: [uidOf(2), uidOf(3)],
      })(),
    ).toMatchObject({ checked: 1, gone: [], ended: 0 });
  });

  it('ends nothing when Auth finds nobody, however long the reviewed list: a wrong project reads as all gone', async () => {
    const store = await filled(250);
    const stripe = createFakeBillingStripe({});
    for (let n = 1; n <= 250; n += 1)
      stripe.add('subscription', `sub_${String(n)}`, customerOf(n), 'active');
    const everyone = new Set(Array.from({ length: 250 }, (_v, n) => uidOf(n + 1)));
    const { auth } = authWith(everyone);
    const report = await createDeletedUsersCheck({
      store,
      auth,
      stripe: stripe.client,
      endBilling: [...everyone],
      maxGone: 1000,
    })();
    expect(report).toMatchObject({
      gone: expect.any(Array) as string[],
      ended: 0,
      stopped: 'no_user_found',
    });
    expect(report.gone).toHaveLength(250);
    expect(stripe.calls.filter((c) => /\.(?:cancel|expire) /.test(c))).toEqual([]);
    expect(await store.get(uidOf(1))).toBe(customerOf(1));
  });

  it('ends nothing when more users are gone than maxGone', async () => {
    const store = await filled(10);
    const stripe = createFakeBillingStripe({});
    for (let n = 1; n <= 10; n += 1)
      stripe.add('subscription', `sub_${String(n)}`, customerOf(n), 'active');
    const goneIds = Array.from({ length: 9 }, (_v, n) => uidOf(n + 1));
    const { auth } = authWith(new Set(goneIds));
    const report = await createDeletedUsersCheck({
      store,
      auth,
      stripe: stripe.client,
      endBilling: goneIds,
      maxGone: 8,
    })();
    expect(report).toMatchObject({ ended: 0, stopped: 'too_many_gone', changed: 9 });
    expect(stripe.status('sub_1')).toBe('active');
    // the same run with a larger limit ends them
    const again = await createDeletedUsersCheck({
      store,
      auth,
      stripe: stripe.client,
      endBilling: goneIds,
      maxGone: 9,
    })();
    expect(again).toMatchObject({ ended: 9, stopped: null });
  });

  it('ends billing only for the ids in the reviewed list, not for every gone user', async () => {
    const store = await filled(4);
    const stripe = createFakeBillingStripe({});
    for (let n = 1; n <= 4; n += 1)
      stripe.add('subscription', `sub_${String(n)}`, customerOf(n), 'active');
    const { auth } = authWith(new Set([uidOf(2), uidOf(3)]));
    const report = await createDeletedUsersCheck({
      store,
      auth,
      stripe: stripe.client,
      endBilling: [uidOf(2), uidOf(4)],
    })();
    expect(report).toMatchObject({ gone: [uidOf(2), uidOf(3)], ended: 1, changed: 1 });
    expect(stripe.status('sub_2')).toBe('canceled');
    expect(stripe.status('sub_3')).toBe('active');
    expect(stripe.status('sub_4')).toBe('active');
  });

  it('looks again just before ending: a user that exists again, or that the second answer does not name, is left alone', async () => {
    const store = await filled(3);
    const stripe = createFakeBillingStripe({});
    for (let n = 1; n <= 3; n += 1)
      stripe.add('subscription', `sub_${String(n)}`, customerOf(n), 'active');
    let call = 0;
    const auth: AuthUserLookup = {
      getUsers(identifiers) {
        call += 1;
        const ids = identifiers.map((i) => i.uid);
        // first look: user 1 is alive, 2 and 3 are gone. second look: 2 exists again, 3 cannot be answered
        if (call === 1)
          return Promise.resolve({
            users: [{ uid: uidOf(1) }],
            notFound: [{ uid: uidOf(2) }, { uid: uidOf(3) }],
          });
        if (ids.includes(uidOf(2)))
          return Promise.resolve({ users: [{ uid: uidOf(2) }], notFound: [] });
        return Promise.reject(new Error('unavailable'));
      },
    };
    const report = await createDeletedUsersCheck({
      store,
      auth,
      stripe: stripe.client,
      endBilling: [uidOf(2), uidOf(3)],
    })();
    expect(report).toMatchObject({ gone: [uidOf(2), uidOf(3)], ended: 0, changed: 2 });
    expect(stripe.status('sub_2')).toBe('active');
    expect(stripe.status('sub_3')).toBe('active');
    expect(await store.get(uidOf(2))).toBe(customerOf(2));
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
      endBilling: [uidOf(1)],
      log: (e) => logs.push(e),
    })();
    expect(report).toMatchObject({ checked: 0, gone: [], unchecked: 3, ended: 0, failed: 0 });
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
      endBilling: [uidOf(2), uidOf(3), uidOf(4)],
    })();
    expect(report).toMatchObject({ checked: 2, gone: [uidOf(4)], unchecked: 2, ended: 1 });
    expect(stripe.status('sub_2')).toBe('active');
    expect(stripe.status('sub_3')).toBe('active');
    expect(stripe.status('sub_4')).toBe('canceled');
  });

  it('keeps the mapping of a gone user whose billing could not be ended, and reports it', async () => {
    const store = await filled(2);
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
      endBilling: [uidOf(1)],
    })();
    expect(report).toMatchObject({ gone: [uidOf(1)], ended: 0, failed: 1 });
    expect(await store.get(uidOf(1))).toBe(customerOf(1));
  });
});

describe('the deleted-users check, set up wrongly', () => {
  it('refuses endBilling without a Stripe client that can end billing', () => {
    const { auth } = authWith(new Set());
    expect(() =>
      createDeletedUsersCheck({
        store: createMemoryCustomerStore(),
        auth,
        endBilling: [uidOf(1)],
      }),
    ).toThrow(TypeError);
  });

  it('refuses endBilling that is not a list of user ids, and a bad limit', () => {
    const { auth } = authWith(new Set());
    const store = createMemoryCustomerStore();
    expect(() => createDeletedUsersCheck({ store, auth, endBilling: true as never })).toThrow(
      /list of user ids/,
    );
    expect(() => createDeletedUsersCheck({ store, auth, endBilling: [1] as never })).toThrow(
      TypeError,
    );
    expect(() => createDeletedUsersCheck({ store, auth, maxGone: 0 })).toThrow(RangeError);
  });

  it('refuses a store that cannot list and an Auth without getUsers', () => {
    const { auth } = authWith(new Set());
    expect(() => createDeletedUsersCheck({ store: {} as never, auth })).toThrow(/listMappings/);
    expect(() =>
      createDeletedUsersCheck({ store: createMemoryCustomerStore(), auth: {} as never }),
    ).toThrow(/getUsers/);
  });
});

describe.each([
  ['memory', () => createMemoryCustomerStore()],
  ['firestore', () => createFirestoreCustomerStore(createFakePaymentDb())],
] as const)(
  'a run of the deleted-users check that covers part of the mappings, in the %s customer store',
  (_name, makeStore) => {
    /** The store, and its user ids in the order it lists them (the Firestore store lists by document id, not by user id). */
    async function filled(count: number) {
      const store = makeStore();
      for (let n = 1; n <= count; n += 1) await store.putIfAbsent(uidOf(n), customerOf(n));
      const order: string[] = [];
      for await (const mapping of store.listMappings()) order.push(mapping.uid);
      return { store, order };
    }
    const customerOfUid = (uid: string) => customerOf(Number(uid.slice(-4)));

    it('returns a cursor when limited, and a second run from it covers the rest once', async () => {
      const { store, order } = await filled(7);
      const gone = [order[1], order[4], order[6]] as string[];
      const { auth, batches } = authWith(new Set(gone));
      const check = createDeletedUsersCheck({ store, auth });
      const first = await check({ maxMappings: 3 });
      expect(first).toMatchObject({ checked: 3, gone: [order[1]] });
      expect(first.next).toEqual(expect.any(String));
      const second = await check({ maxMappings: 3, startAfter: first.next ?? '' });
      expect(second).toMatchObject({ checked: 3, gone: [order[4]] });
      expect(second.next).toEqual(expect.any(String));
      const third = await check({ maxMappings: 3, startAfter: second.next ?? '' });
      expect(third).toMatchObject({ checked: 1, gone: [order[6]], next: null });
      // each mapping was asked about once, one lookup for each run
      expect(batches.flat()).toEqual(order);
      expect(batches).toHaveLength(3);
    });

    it('has no cursor when the limit is exactly the number of mappings, or larger', async () => {
      const { store, order } = await filled(4);
      const { auth } = authWith(new Set());
      const check = createDeletedUsersCheck({ store, auth });
      expect(await check({ maxMappings: 4 })).toMatchObject({ checked: 4, next: null });
      expect(await check({ maxMappings: 100 })).toMatchObject({ checked: 4, next: null });
      const part = await check({ maxMappings: 3 });
      expect(await check({ startAfter: part.next ?? '' })).toMatchObject({
        checked: 1,
        next: null,
      });
      expect(order).toHaveLength(4);
    });

    it('applies the guard against a wrong Auth setup to each run on its own', async () => {
      const { store, order } = await filled(6);
      const stripe = createFakeBillingStripe({});
      for (const uid of order)
        stripe.add('subscription', `sub_${uid}`, customerOfUid(uid), 'active');
      // the first three users in the order are all gone, the last three exist
      const gone = order.slice(0, 3);
      const { auth } = authWith(new Set(gone));
      const check = createDeletedUsersCheck({
        store,
        auth,
        stripe: stripe.client,
        endBilling: gone,
      });
      const first = await check({ maxMappings: 3 });
      expect(first).toMatchObject({ ended: 0, stopped: 'no_user_found' });
      expect(stripe.status(`sub_${gone[0] ?? ''}`)).toBe('active');
      // a part that has a user who exists passes its own guard
      expect(await check({ maxMappings: 6 })).toMatchObject({
        ended: 3,
        stopped: null,
        next: null,
      });
      expect(stripe.status(`sub_${gone[2] ?? ''}`)).toBe('canceled');
    });

    it('counts maxGone per run: a run of two gone users ends them where one run of four would not', async () => {
      const { store, order } = await filled(8);
      const stripe = createFakeBillingStripe({});
      for (const uid of order)
        stripe.add('subscription', `sub_${uid}`, customerOfUid(uid), 'active');
      const gone = [order[0], order[1], order[4], order[5]] as string[];
      const { auth } = authWith(new Set(gone));
      const check = createDeletedUsersCheck({
        store,
        auth,
        stripe: stripe.client,
        endBilling: gone,
        maxGone: 2,
      });
      expect(await check({ maxMappings: 8 })).toMatchObject({ ended: 0, stopped: 'too_many_gone' });
      const first = await check({ maxMappings: 4 });
      expect(first).toMatchObject({ ended: 2, stopped: null });
      const second = await check({ startAfter: first.next ?? '' });
      expect(second).toMatchObject({ ended: 2, stopped: null, next: null });
      expect(stripe.status(`sub_${gone[3] ?? ''}`)).toBe('canceled');
    });

    it('counts a reviewed user outside the part as changed and ends nothing for it', async () => {
      const { store, order } = await filled(6);
      const stripe = createFakeBillingStripe({});
      for (const uid of order)
        stripe.add('subscription', `sub_${uid}`, customerOfUid(uid), 'active');
      const gone = [order[1], order[4]] as string[];
      const { auth } = authWith(new Set(gone));
      const report = await createDeletedUsersCheck({
        store,
        auth,
        stripe: stripe.client,
        endBilling: gone,
      })({ maxMappings: 3 });
      expect(report).toMatchObject({ ended: 1, changed: 1 });
      expect(stripe.status(`sub_${gone[1] ?? ''}`)).toBe('active');
    });

    it('refuses a cursor or limit that cannot be right', async () => {
      const { store } = await filled(2);
      const { auth } = authWith(new Set());
      const check = createDeletedUsersCheck({ store, auth });
      await expect(check({ startAfter: '' })).rejects.toThrow(TypeError);
      await expect(check({ startAfter: 'a/b' })).rejects.toThrow(TypeError);
      await expect(check({ maxMappings: 0 })).rejects.toThrow(RangeError);
      await expect(check({ maxMappings: 1.5 })).rejects.toThrow(RangeError);
      await expect(check({ maxMappings: 10_000_001 })).rejects.toThrow(RangeError);
    });
  },
);

describe('a customer store that ignores startAfter', () => {
  it('fails the run instead of reading the mappings again from the first', async () => {
    const inner = createMemoryCustomerStore();
    for (let n = 1; n <= 3; n += 1) await inner.putIfAbsent(uidOf(n), customerOf(n));
    const store = { ...inner, listMappings: () => inner.listMappings() };
    const { auth } = authWith(new Set());
    await expect(
      createDeletedUsersCheck({ store, auth })({ startAfter: uidOf(2) }),
    ).rejects.toThrow(/startAfter/);
  });
});

describe('a customer store that is written by hand', () => {
  /** A store that lists the given mappings in the order given, from after the cursor `startAfter`, in the byte order of the cursors. */
  const storeOf = (cursors: readonly (string | undefined)[]) => {
    const inner = createMemoryCustomerStore();
    return {
      ...inner,
      // eslint-disable-next-line @typescript-eslint/require-await -- an async generator is the shape of the listing
      async *listMappings(options?: { readonly startAfter?: string }) {
        const from = options?.startAfter === undefined ? -1 : cursors.indexOf(options.startAfter);
        for (const [n, cursor] of cursors.entries()) {
          if (n > from)
            yield { uid: uidOf(n + 1), customerId: customerOf(n + 1), cursor } as {
              uid: string;
              customerId: string;
              cursor: string;
            };
        }
      },
    };
  };

  it('fails the run with a clear message when a mapping has no cursor', async () => {
    const { auth } = authWith(new Set());
    const store = storeOf([undefined, undefined, undefined]);
    await expect(createDeletedUsersCheck({ store, auth })({ maxMappings: 2 })).rejects.toThrow(
      /cursor/,
    );
    await expect(
      createDeletedUsersCheck({ store: storeOf([7 as unknown as string]), auth })(),
    ).rejects.toThrow(/cursor/);
  });

  it('follows the byte order of the store for ids above the basic plane, without a false failure', async () => {
    // U+FF5E comes before U+10000 by bytes, but after it in JavaScript's string order.
    const cursors = ['a\uFF5E', 'a\u{10000}', 'a\u{1F600}'];
    const { auth, batches } = authWith(new Set());
    const store = storeOf(cursors);
    const check = createDeletedUsersCheck({ store, auth });
    const first = await check({ maxMappings: 1 });
    expect(first.next).toBe('a\uFF5E');
    const second = await check({ maxMappings: 1, startAfter: first.next ?? '' });
    expect(second.next).toBe('a\u{10000}');
    const third = await check({ startAfter: second.next ?? '' });
    expect(third).toMatchObject({ checked: 1, next: null });
    expect(batches.flat()).toEqual([uidOf(1), uidOf(2), uidOf(3)]);
  });

  it('still fails when the store lists from before the cursor', async () => {
    const { auth } = authWith(new Set());
    const store = {
      ...storeOf(['a\uFF5E', 'a\u{10000}']),
      listMappings: () => storeOf(['a\uFF5E', 'a\u{10000}']).listMappings(),
    };
    await expect(
      createDeletedUsersCheck({ store, auth })({ startAfter: 'a\u{10000}' }),
    ).rejects.toThrow(/startAfter/);
  });
});

describe('the memory customer store lists ids above the basic plane in byte order', () => {
  it('lists, and resumes after a cursor, in the order Firestore gives document ids', async () => {
    const store = createMemoryCustomerStore();
    const ids = ['a\u{1F600}', 'a\uFF5E', 'a\u{10000}'];
    for (const [n, id] of ids.entries()) await store.putIfAbsent(id, customerOf(n + 1));
    const listed: string[] = [];
    for await (const m of store.listMappings()) listed.push(m.uid);
    expect(listed).toEqual(['a\uFF5E', 'a\u{10000}', 'a\u{1F600}']);
    const after: string[] = [];
    for await (const m of store.listMappings({ startAfter: 'a\uFF5E' })) after.push(m.uid);
    expect(after).toEqual(['a\u{10000}', 'a\u{1F600}']);
  });
});
