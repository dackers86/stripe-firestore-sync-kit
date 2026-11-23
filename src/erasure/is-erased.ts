import type { ErasedUserStore } from './erased-types.js';

/** True when an erased-user store was given and it says the user was erased. Without a store nothing is ever erased: the handlers behave as before. */
export async function isErased(store: ErasedUserStore | undefined, uid: string): Promise<boolean> {
  return store !== undefined && (await store.isErased(uid));
}
