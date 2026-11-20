import { decideWrite } from './order.js';
import type { StoredSubscription, SubscriptionStore } from './types.js';

/** An in-memory subscription store, for tests and local use. It applies the same ordering rule as any other store. */
export interface MemorySubscriptionStore extends SubscriptionStore {
  get(id: string): StoredSubscription | undefined;
  size(): number;
}

export function createMemorySubscriptionStore(): MemorySubscriptionStore {
  const docs = new Map<string, StoredSubscription>();
  return {
    upsert(snapshot, fetchedAtMs) {
      const result = decideWrite(docs.get(snapshot.id), snapshot, fetchedAtMs);
      if (result === 'written') {
        docs.set(snapshot.id, {
          uid: snapshot.uid,
          customerId: snapshot.customerId,
          status: snapshot.status,
          priceIds: [...snapshot.priceIds],
          currentPeriodEnd:
            snapshot.currentPeriodEnd === null ? null : new Date(snapshot.currentPeriodEnd * 1000),
          cancelAtPeriodEnd: snapshot.cancelAtPeriodEnd,
          trialEnd: snapshot.trialEnd == null ? null : new Date(snapshot.trialEnd * 1000),
          syncedAtMs: fetchedAtMs,
        });
      }
      return Promise.resolve(result);
    },
    get: (id) => docs.get(id),
    size: () => docs.size,
  };
}
