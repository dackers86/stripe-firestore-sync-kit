import type { TrialStore } from './types.js';

/** An in-memory trial store for tests and local runs. The first claim for a user and a price wins. */
export function createMemoryTrialStore(): TrialStore {
  const claims = new Set<string>();
  const keyOf = (uid: string, priceId: string): string => JSON.stringify([uid, priceId]);
  return {
    claim: (uid, priceId) => {
      const key = keyOf(uid, priceId);
      if (claims.has(key)) return Promise.resolve(false);
      claims.add(key);
      return Promise.resolve(true);
    },
    release: (uid, priceId) => {
      claims.delete(keyOf(uid, priceId));
      return Promise.resolve();
    },
  };
}
