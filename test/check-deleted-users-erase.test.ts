// With `erase`, the deleted-users check runs the owner's erase function for the reviewed ids only, behind the guards of `endBilling`.
import { describe, expect, it } from 'vitest';
import {
  createDeletedUsersCheck,
  createMemoryCustomerStore,
  createUserErasure,
  type AuthUserLookup,
  type CheckDeletedUsersLogEntry,
} from '../src/index.js';
import { createFakeBillingStripe } from './support/fake-billing-stripe.js';
import { createFakeErasureDb } from './support/fake-erasure-db.js';

const uidOf = (n: number) => `uid-${String(n)}`;
const customerOf = (n: number) => `cus_${String(n)}`;

async function filled(count: number) {
  const store = createMemoryCustomerStore();
  for (let n = 1; n <= count; n += 1) await store.putIfAbsent(uidOf(n), customerOf(n));
  return store;
}

/** An Auth that has every user except `gone`; a test can change the set between the two looks. */
function authWith(gone: Set<string>): AuthUserLookup {
  return {
    getUsers: (identifiers) =>
      Promise.resolve({
        users: identifiers.filter((i) => !gone.has(i.uid)),
        notFound: identifiers.filter((i) => gone.has(i.uid)),
      }),
  };
}

/** An erase function that only keeps the ids it was called with. */
function recorder(result: () => Promise<unknown> = () => Promise.resolve()) {
  const seen: string[] = [];
  const eraseUser = (event: { readonly data: { readonly uid: string } }) => {
    seen.push(event.data.uid);
    return result();
  };
  return { seen, eraseUser };
}

describe('the deleted-users check with erase', () => {
  it('erases nothing unless it is given', async () => {
    const report = await createDeletedUsersCheck({
      store: await filled(2),
      auth: authWith(new Set([uidOf(2)])),
    })();
    expect(report).toMatchObject({ gone: [uidOf(2)], erased: 0, ended: 0, changed: 0 });
  });

  it('erases the reviewed gone users with the user erasure, and no one else', async () => {
    const store = await filled(3);
    const db = createFakeErasureDb();
    for (let n = 1; n <= 3; n += 1) {
      db.put(`stripePayments/pi_${String(n)}`, { firebaseUid: uidOf(n) });
      db.put(`stripeCustomerRecords/${customerOf(n)}`, { firebaseUid: uidOf(n) });
    }
    const stripe = createFakeBillingStripe({});
    for (let n = 1; n <= 3; n += 1)
      stripe.add('subscription', `sub_${String(n)}`, customerOf(n), 'active');
    const logs: CheckDeletedUsersLogEntry[] = [];
    const check = createDeletedUsersCheck({
      store,
      auth: authWith(new Set([uidOf(2), uidOf(3)])),
      // user 1 still exists, user 3 was not reviewed
      erase: {
        users: [uidOf(1), uidOf(2)],
        eraseUser: createUserErasure({ db, store, stripe: stripe.client, erased: false }),
      },
      log: (entry) => logs.push(entry),
    });
    const report = await check();
    expect(report).toMatchObject({ erased: 1, ended: 0, failed: 0, changed: 1, stopped: null });
    expect([...db.docs.keys()].sort()).toEqual([
      'stripeCustomerRecords/cus_1',
      'stripeCustomerRecords/cus_3',
      'stripePayments/pi_1',
      'stripePayments/pi_3',
    ]);
    expect(stripe.status('sub_1')).toBe('active');
    expect(stripe.status('sub_2')).toBe('canceled');
    expect(stripe.status('sub_3')).toBe('active');
    expect(await store.get(uidOf(2))).toBeUndefined();
    expect(await store.get(uidOf(3))).toBe(customerOf(3));
    expect(logs).toContainEqual({ code: 'erase_done' });
    expect(await check()).toMatchObject({ erased: 0, changed: 2 });
  });

  it('no longer lists a user whose erasure left Stripe as it is, though billing goes on', async () => {
    const store = await filled(2);
    const stripe = createFakeBillingStripe({});
    stripe.add('subscription', 'sub_2', customerOf(2), 'active');
    const check = createDeletedUsersCheck({
      store,
      auth: authWith(new Set([uidOf(2)])),
      erase: {
        users: [uidOf(2)],
        eraseUser: createUserErasure({
          db: createFakeErasureDb(),
          store,
          cancelSubscriptions: false,
          erased: false,
        }),
      },
    });
    expect(await check()).toMatchObject({ erased: 1, failed: 0 });
    expect(await store.get(uidOf(2))).toBeUndefined();
    expect(stripe.status('sub_2')).toBe('active');
    expect(await check()).toMatchObject({ gone: [] });
  });

  it('erases nothing when no user is found alive', async () => {
    const { seen, eraseUser } = recorder();
    const report = await createDeletedUsersCheck({
      store: await filled(2),
      auth: authWith(new Set([uidOf(1), uidOf(2)])),
      erase: { users: [uidOf(1), uidOf(2)], eraseUser },
    })();
    expect(report).toMatchObject({ erased: 0, changed: 2, stopped: 'no_user_found' });
    expect(seen).toEqual([]);
  });

  it('erases nothing when more users are gone than maxGone', async () => {
    const { seen, eraseUser } = recorder();
    const report = await createDeletedUsersCheck({
      store: await filled(4),
      auth: authWith(new Set([uidOf(1), uidOf(2), uidOf(3)])),
      erase: { users: [uidOf(1)], eraseUser },
      maxGone: 2,
    })();
    expect(report).toMatchObject({ erased: 0, changed: 1, stopped: 'too_many_gone' });
    expect(seen).toEqual([]);
  });

  it.each([
    ['exists again', { users: [{ uid: uidOf(2) }], notFound: [] }],
    ['is not named', { users: [], notFound: [] }],
    ['cannot be looked up', undefined],
  ])('leaves a user that %s at the second look', async (_name, second) => {
    const { seen, eraseUser } = recorder();
    let looks = 0;
    const first = authWith(new Set([uidOf(2)]));
    const auth: AuthUserLookup = {
      getUsers: (identifiers) => {
        looks += 1;
        if (looks === 1) return first.getUsers(identifiers);
        return second === undefined
          ? Promise.reject(new Error('auth down'))
          : Promise.resolve(second);
      },
    };
    const report = await createDeletedUsersCheck({
      store: await filled(2),
      auth,
      erase: { users: [uidOf(2)], eraseUser },
    })();
    expect(looks).toBe(2);
    expect(report).toMatchObject({ erased: 0, changed: 1 });
    expect(seen).toEqual([]);
  });

  it.each([
    ['rejects', () => Promise.reject(new Error('stripe down'))],
    ['answers that it skipped the user', () => Promise.resolve({ skipped: 'invalid_user' })],
  ])('counts a user as failed when the erase function %s, and goes on', async (_name, result) => {
    const { seen, eraseUser } = recorder(result);
    const logs: CheckDeletedUsersLogEntry[] = [];
    const report = await createDeletedUsersCheck({
      store: await filled(3),
      auth: authWith(new Set([uidOf(2), uidOf(3)])),
      erase: { users: [uidOf(2), uidOf(3)], eraseUser },
      log: (entry) => logs.push(entry),
    })();
    expect(seen).toEqual([uidOf(2), uidOf(3)]);
    expect(report).toMatchObject({ erased: 0, failed: 2 });
    expect(logs.filter((l) => l.code === 'erase_failed')).toHaveLength(2);
    expect(logs.filter((l) => l.code === 'erase_done')).toEqual([]);
  });

  it('refuses a wrong setup when the check is created', async () => {
    const store = await filled(1);
    const auth = authWith(new Set());
    const { eraseUser } = recorder();
    const make = (extra: object) => () => createDeletedUsersCheck({ store, auth, ...extra });
    expect(make({ erase: true })).toThrow(TypeError);
    expect(make({ erase: eraseUser })).toThrow(TypeError);
    expect(make({ erase: { users: [uidOf(1)] } })).toThrow(TypeError);
    expect(make({ erase: { eraseUser } })).toThrow(TypeError);
    expect(make({ erase: { users: [1], eraseUser } })).toThrow(TypeError);
    expect(make({ erase: { users: [], eraseUser }, endBilling: [] })).toThrow(TypeError);
    expect(make({ erase: { users: [], eraseUser } })).not.toThrow();
  });
});
