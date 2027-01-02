// The second look of the deleted-users check is made for each reviewed user just before acting on that user.
import { describe, expect, it } from 'vitest';
import {
  createDeletedUsersCheck,
  createMemoryCustomerStore,
  type AuthUserLookup,
} from '../src/index.js';
import { createFakeBillingStripe } from './support/fake-billing-stripe.js';

async function filled() {
  const store = createMemoryCustomerStore();
  for (const n of [1, 2, 3]) await store.putIfAbsent(`uid-${String(n)}`, `cus_${String(n)}`);
  return store;
}

/** uid-2 and uid-3 are gone; `gone` and `down` can be changed while the run goes on. */
function changingAuth() {
  const gone = new Set(['uid-2', 'uid-3']);
  const state = { down: false };
  const auth: AuthUserLookup = {
    getUsers: (identifiers) =>
      state.down
        ? Promise.reject(new Error('Auth is down'))
        : Promise.resolve({
            users: identifiers.filter((i) => !gone.has(i.uid)),
            notFound: identifiers.filter((i) => gone.has(i.uid)),
          }),
  };
  return { auth, gone, state };
}

const meanwhile = {
  'exists again': (t: ReturnType<typeof changingAuth>) => t.gone.delete('uid-3'),
  'cannot be looked up': (t: ReturnType<typeof changingAuth>) => (t.state.down = true),
};

describe('the deleted-users check looks each reviewed user up just before acting', () => {
  it.each(['exists again', 'cannot be looked up'] as const)(
    'does not erase a user that %s while an earlier one is erased',
    async (what) => {
      const t = changingAuth();
      const erased: string[] = [];
      const report = await createDeletedUsersCheck({
        store: await filled(),
        auth: t.auth,
        erase: {
          users: ['uid-2', 'uid-3'],
          eraseUser: ({ data }) => {
            erased.push(data.uid);
            meanwhile[what](t);
            return Promise.resolve();
          },
        },
      })();
      expect(erased).toEqual(['uid-2']);
      expect(report).toMatchObject({ erased: 1, changed: 1, failed: 0 });
    },
  );

  it.each(['exists again', 'cannot be looked up'] as const)(
    'does not end the billing of a user that %s while an earlier one is ended',
    async (what) => {
      const t = changingAuth();
      const store = await filled();
      const stripe = createFakeBillingStripe({});
      for (const n of [2, 3])
        stripe.add('subscription', `sub_${String(n)}`, `cus_${String(n)}`, 'active');
      const remove = store.remove.bind(store);
      store.remove = async (uid) => {
        meanwhile[what](t);
        return remove(uid);
      };
      const report = await createDeletedUsersCheck({
        store,
        auth: t.auth,
        endBilling: ['uid-2', 'uid-3'],
        stripe: stripe.client,
      })();
      expect(report).toMatchObject({ ended: 1, changed: 1, failed: 0 });
      expect(stripe.status('sub_2')).toBe('canceled');
      expect(stripe.status('sub_3')).toBe('active');
    },
  );
});
