import type { ErasedUserStore } from './erased-types.js';

/** An in-memory erased-user store, for tests and local use. */
export function createMemoryErasedStore(): ErasedUserStore {
  const erased = new Set<string>();
  return {
    isErased: (uid) => Promise.resolve(erased.has(uid)),
    mark: (uid) => {
      erased.add(uid);
      return Promise.resolve();
    },
    clear: (uid) => {
      erased.delete(uid);
      return Promise.resolve();
    },
  };
}
