// The report of the deleted-users check names the users it erased, ended and failed for, and counts the customers an erasure left alone, in the
// returned report only.
import { describe, expect, it } from 'vitest';
import {
  createDeletedUsersCheck,
  createMemoryCustomerStore,
  ErasureIncompleteError,
  type AuthUserLookup,
} from '../src/index.js';
import { createFakeBillingStripe } from './support/fake-billing-stripe.js';

const GONE = ['uid-2', 'uid-3', 'uid-4'];

async function filled() {
  const store = createMemoryCustomerStore();
  for (const n of [1, 2, 3, 4]) await store.putIfAbsent(`uid-${String(n)}`, `cus_${String(n)}`);
  return store;
}

const auth: AuthUserLookup = {
  getUsers: (identifiers) =>
    Promise.resolve({
      users: identifiers.filter((i) => !GONE.includes(i.uid)),
      notFound: identifiers.filter((i) => GONE.includes(i.uid)),
    }),
};

describe('the deleted-users report names its users', () => {
  it('lists the erased and the failed users, and counts the customers left alone on their own', async () => {
    const entries: unknown[] = [];
    const report = await createDeletedUsersCheck({
      store: await filled(),
      auth,
      erase: {
        users: GONE,
        eraseUser: ({ data }) => {
          if (data.uid === 'uid-3') return Promise.reject(new ErasureIncompleteError(['x'], 2));
          if (data.uid === 'uid-4') return Promise.resolve({ skippedCustomers: 1 });
          return Promise.resolve({ skippedCustomers: 0 });
        },
      },
      log: (entry) => entries.push(entry),
    })();
    expect(report).toMatchObject({ erased: 2, failed: 1, skippedCustomers: 3 });
    expect(report.erasedUsers).toEqual(['uid-2', 'uid-4']);
    expect(report.failedUsers).toEqual(['uid-3']);
    expect(report.endedUsers).toEqual([]);
    // the ids are in the returned report only
    expect(JSON.stringify(entries)).not.toMatch(/uid-|cus_/);
  });

  it('lists the users whose billing was ended and the ones for which it failed', async () => {
    const store = await filled();
    const stripe = createFakeBillingStripe({});
    for (const n of [2, 3, 4])
      stripe.add('subscription', `sub_${String(n)}`, `cus_${String(n)}`, 'active');
    const remove = store.remove.bind(store);
    store.remove = (uid) => (uid === 'uid-3' ? Promise.reject(new Error('down')) : remove(uid));
    const entries: unknown[] = [];
    const report = await createDeletedUsersCheck({
      store,
      auth,
      endBilling: GONE,
      stripe: stripe.client,
      log: (entry) => entries.push(entry),
    })();
    expect(report).toMatchObject({ ended: 2, failed: 1, skippedCustomers: 0 });
    expect(report.endedUsers).toEqual(['uid-2', 'uid-4']);
    expect(report.failedUsers).toEqual(['uid-3']);
    expect(report.erasedUsers).toEqual([]);
    expect(JSON.stringify(entries)).not.toMatch(/uid-|cus_/);
  });

  it('names nobody when the check only reports', async () => {
    const report = await createDeletedUsersCheck({ store: await filled(), auth })();
    expect(report).toMatchObject({ endedUsers: [], erasedUsers: [], failedUsers: [] });
    expect(report.skippedCustomers).toBe(0);
    expect(report.gone).toEqual(GONE);
  });
});
