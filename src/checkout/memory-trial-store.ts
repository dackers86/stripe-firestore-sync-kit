import type { TrialStore } from './types.js';

/** An in-memory trial store for tests and local runs. The first claim for a user and a price wins. */
export function createMemoryTrialStore(): TrialStore {
  /** The id of each claim that is held. */
  const claims = new Map<string, string>();
  const keyOf = (uid: string, priceId: string): string => JSON.stringify([uid, priceId]);
  return {
    claim: (uid, priceId, claimId) => {
      const key = keyOf(uid, priceId);
      if (claims.has(key)) return Promise.resolve(false);
      claims.set(key, claimId);
      return Promise.resolve(true);
    },
    releaseClaim: (uid, priceId, claimId) => {
      const key = keyOf(uid, priceId);
      if (claimId !== undefined && claims.get(key) === claimId) claims.delete(key);
      return Promise.resolve();
    },
  };
}
