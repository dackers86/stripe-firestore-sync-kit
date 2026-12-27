import { randomUUID } from 'node:crypto';
import { decideWrite, NO_RECORD, revisionOf } from './order.js';
import type { StoredSubscription, SubscriptionStore } from './types.js';

/** An in-memory subscription store, for tests and local use. It applies the same ordering rule as any other store. */
export interface MemorySubscriptionStore extends SubscriptionStore {
  get(id: string): StoredSubscription | undefined;
  size(): number;
}

export function createMemorySubscriptionStore(): MemorySubscriptionStore {
  const docs = new Map<string, StoredSubscription>();
  const marks = new Map<string, string>();
  const revision = (id: string): string => {
    const doc = docs.get(id);
    return doc === undefined ? NO_RECORD : revisionOf(marks.get(id), doc.syncedAtMs);
  };
  return {
    revision: (id) => Promise.resolve(revision(id)),
    upsert(snapshot, fetchedAtMs, expected) {
      const doc = docs.get(snapshot.id);
      const stored = doc && { status: doc.status, revision: revision(snapshot.id) };
      const result = decideWrite(stored, snapshot, expected);
      if (result === 'written') {
        marks.set(snapshot.id, randomUUID());
        docs.set(snapshot.id, {
          uid: snapshot.uid,
          ...(snapshot.movedFrom !== undefined && snapshot.movedFrom.length > 0
            ? { movedFrom: [...snapshot.movedFrom] }
            : {}),
          customerId: snapshot.customerId,
          status: snapshot.status,
          priceIds: [...snapshot.priceIds],
          items: (snapshot.items ?? []).map((item) => ({
            priceId: item.priceId,
            quantity: item.quantity,
          })),
          pauseCollection:
            snapshot.pauseCollection == null
              ? null
              : {
                  behavior: snapshot.pauseCollection.behavior,
                  resumesAt:
                    snapshot.pauseCollection.resumesAt === null
                      ? null
                      : new Date(snapshot.pauseCollection.resumesAt * 1000),
                },
          requiresAttention:
            snapshot.requiresAttention == null
              ? null
              : {
                  reason: snapshot.requiresAttention.reason,
                  invoiceId: snapshot.requiresAttention.invoiceId,
                  failedAt:
                    snapshot.requiresAttention.failedAt === null
                      ? null
                      : new Date(snapshot.requiresAttention.failedAt * 1000),
                },
          currentPeriodEnd:
            snapshot.currentPeriodEnd === null ? null : new Date(snapshot.currentPeriodEnd * 1000),
          cancelAtPeriodEnd: snapshot.cancelAtPeriodEnd,
          cancelAt: snapshot.cancelAt == null ? null : new Date(snapshot.cancelAt * 1000),
          canceledAt: snapshot.canceledAt == null ? null : new Date(snapshot.canceledAt * 1000),
          trialEnd: snapshot.trialEnd == null ? null : new Date(snapshot.trialEnd * 1000),
          created: snapshot.created == null ? null : new Date(snapshot.created * 1000),
          syncedAtMs: fetchedAtMs,
        });
      }
      return Promise.resolve(result);
    },
    storedUser(id) {
      const doc = docs.get(id);
      return Promise.resolve(
        doc === undefined
          ? undefined
          : {
              uid: doc.uid,
              customerId: doc.customerId,
              ...(doc.movedFrom === undefined ? {} : { movedFrom: doc.movedFrom }),
            },
      );
    },
    settleMoved(id, uids) {
      const doc = docs.get(id);
      if (doc?.movedFrom === undefined) return Promise.resolve();
      const { movedFrom, ...rest } = doc;
      const left = movedFrom.filter((uid) => !uids.includes(uid));
      docs.set(id, left.length === 0 ? rest : { ...rest, movedFrom: left });
      return Promise.resolve();
    },
    listForUser(uid, limit) {
      const own = [...docs.entries()].filter(([, doc]) => doc.uid === uid);
      return Promise.resolve({
        subscriptions: own.slice(0, limit).map(([id, doc]) => ({
          id,
          status: doc.status,
          priceIds: doc.priceIds,
          createdMs: doc.created?.getTime() ?? 0,
          ...(doc.pauseCollection === null ? {} : { paused: true }),
        })),
        truncated: own.length > limit,
      });
    },
    get: (id) => docs.get(id),
    size: () => docs.size,
  };
}
