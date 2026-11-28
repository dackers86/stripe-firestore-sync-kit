import type { SubscriptionSnapshot, SubscriptionStore } from '../../src/subscriptions/types.js';

/** A write as one handler makes it when no other is at work: it reads the revision, then writes. */
export async function upsert(
  store: SubscriptionStore,
  snapshot: SubscriptionSnapshot & { readonly uid: string },
  fetchedAtMs: number,
) {
  return store.upsert(snapshot, fetchedAtMs, await store.revision(snapshot.id));
}
