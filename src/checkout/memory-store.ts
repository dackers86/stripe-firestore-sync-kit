import type { RemovableCustomerStore } from './types.js';

/** An in-memory customer store for tests and local runs. The first customer written for a user id is kept. */
export function createMemoryCustomerStore(): RemovableCustomerStore {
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
  };
}
