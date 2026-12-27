import type { ListableCustomerStore, RemovableCustomerStore } from './types.js';
import { compareByBytes } from './cursor-order.js';

/** An in-memory customer store for tests and local runs. The first customer written for a user id is kept. */
export function createMemoryCustomerStore(): RemovableCustomerStore & ListableCustomerStore {
  const customers = new Map<string, string>();
  return {
    get: (uid) => Promise.resolve(customers.get(uid)),
    putIfAbsent: (uid, customerId) => {
      const existing = customers.get(uid);
      if (existing !== undefined) return Promise.resolve(existing);
      customers.set(uid, customerId);
      return Promise.resolve(customerId);
    },
    replace: (uid, oldId, newId) => {
      if (customers.get(uid) === oldId) customers.set(uid, newId);
      return Promise.resolve(customers.get(uid));
    },
    remove: (uid) => Promise.resolve(customers.delete(uid)),
    // eslint-disable-next-line @typescript-eslint/require-await -- an async generator is the shape of the listing
    async *listMappings(options) {
      const after = options?.startAfter;
      for (const [uid, customerId] of [...customers.entries()].sort(([x], [y]) =>
        compareByBytes(x, y),
      )) {
        if (after !== undefined && compareByBytes(uid, after) <= 0) continue;
        yield { uid, customerId, cursor: uid };
      }
    },
  };
}
