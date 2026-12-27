import { randomUUID } from 'node:crypto';
import type { FirestoreDatabase } from '../webhook/firestore-store.js';
import { decideWrite, NO_RECORD, revisionOf } from './order.js';
import type { SubscriptionStore } from './types.js';

/** A Firestore database that can also run the one query the store makes: the documents of one user. A `Firestore` of `firebase-admin` has this shape. */
export interface SubscriptionDatabase extends FirestoreDatabase {
  collection(path: string): ReturnType<FirestoreDatabase['collection']> & {
    where(
      field: string,
      op: '==',
      value: string,
    ): {
      limit(count: number): {
        get(): Promise<{
          readonly docs: readonly {
            readonly id: string;
            data(): Record<string, unknown>;
          }[];
        }>;
      };
    };
  };
}

export interface FirestoreSubscriptionStoreOptions {
  /** The collection that holds one document per subscription. Default `stripeSubscriptions`. */
  readonly collection?: string;
}

const COLLECTION = /^[A-Za-z][A-Za-z0-9_-]{0,99}$/;

/** The user ids of a stored `movedFrom` list; anything else reads as an empty list. */
function movedFromOf(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((uid): uid is string => typeof uid === 'string' && uid !== '')
    : [];
}

/** Reads a stored time that may be a date, a Firestore timestamp (which has `toMillis`) or a number of milliseconds. */
function millisOf(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  if (typeof value === 'object' && value !== null) {
    const toMillis = (value as { toMillis?: unknown }).toMillis;
    if (typeof toMillis === 'function') {
      const ms: unknown = (toMillis as () => unknown).call(value);
      if (typeof ms === 'number') return ms;
    }
  }
  return 0;
}

/**
 * A subscription store on Firestore. `upsert` reads the document and writes it in one transaction, applying `decideWrite`, so state
 * fetched before the stored write or a revived cancellation never replaces what is stored. The document is `stripeSubscriptions/{subscriptionId}`
 * and holds the user id, customer id, status, price ids, the items with their quantities, the pause of payment collection, `requiresAttention` (null, or the reason, invoice id and failure time of an invoice that cannot collect payment), current period end, the cancel flag `syncedAt` (the fetch time) and `revision` (a random mark that every write changes).
 * Clients are expected to read only their own documents, and none to write: that is a Firestore security rule, not code here.
 */
export function createFirestoreSubscriptionStore(
  db: SubscriptionDatabase,
  options: FirestoreSubscriptionStoreOptions = {},
): SubscriptionStore {
  if (typeof (db as Partial<FirestoreDatabase> | undefined)?.runTransaction !== 'function') {
    throw new TypeError('db must be a Firestore database');
  }
  const collection = options.collection ?? 'stripeSubscriptions';
  if (!COLLECTION.test(collection))
    throw new TypeError('collection is not a valid collection name');
  /** What the write rule needs of a stored document. */
  const storedOf = (data: Record<string, unknown> | undefined) =>
    data === undefined
      ? undefined
      : {
          status: typeof data['status'] === 'string' ? data['status'] : '',
          revision: revisionOf(data['revision'], millisOf(data['syncedAt'])),
        };
  return {
    revision(subscriptionId) {
      const ref = db.collection(collection).doc(subscriptionId);
      return db.runTransaction(async (transaction) => {
        const current = await transaction.get(ref);
        return storedOf(current.exists ? current.data() : undefined)?.revision ?? NO_RECORD;
      });
    },
    storedUser(subscriptionId) {
      const ref = db.collection(collection).doc(subscriptionId);
      return db.runTransaction(async (transaction) => {
        const current = await transaction.get(ref);
        const data = current.exists ? current.data() : undefined;
        const uid = data?.['uid'];
        const customerId = data?.['customerId'];
        if (typeof uid !== 'string' || uid === '' || typeof customerId !== 'string')
          return undefined;
        const movedFrom = movedFromOf(data?.['movedFrom']);
        return movedFrom.length === 0 ? { uid, customerId } : { uid, customerId, movedFrom };
      });
    },
    settleMoved(subscriptionId, uids) {
      const ref = db.collection(collection).doc(subscriptionId);
      return db.runTransaction(async (transaction) => {
        const current = await transaction.get(ref);
        const data = current.exists ? current.data() : undefined;
        if (data === undefined) return;
        const waiting = movedFromOf(data['movedFrom']);
        if (waiting.length === 0) return;
        const rest = { ...data };
        delete rest['movedFrom'];
        const left = waiting.filter((uid) => !uids.includes(uid));
        // the revision stays as it is: only the list changes
        transaction.set(ref, left.length === 0 ? rest : { ...rest, movedFrom: left });
      });
    },
    async listForUser(uid, limit) {
      if (typeof uid !== 'string' || uid === '') throw new TypeError('not a user id');
      if (!Number.isInteger(limit) || limit < 1)
        throw new TypeError('limit must be a positive whole number');
      const result = await db
        .collection(collection)
        .where('uid', '==', uid)
        .limit(limit + 1)
        .get();
      const rows = result.docs.flatMap((doc) => {
        const data = doc.data();
        if (data['uid'] !== uid || typeof data['status'] !== 'string') return [];
        const priceIds = data['priceIds'];
        return [
          {
            id: doc.id,
            status: data['status'],
            priceIds: Array.isArray(priceIds)
              ? priceIds.filter((p): p is string => typeof p === 'string')
              : [],
            createdMs: millisOf(data['created']),
            ...(typeof data['pauseCollection'] === 'object' && data['pauseCollection'] !== null
              ? { paused: true }
              : {}),
          },
        ];
      });
      return { subscriptions: rows.slice(0, limit), truncated: result.docs.length > limit };
    },
    upsert(snapshot, fetchedAtMs, expected) {
      const ref = db.collection(collection).doc(snapshot.id);
      return db.runTransaction(async (transaction) => {
        const current = await transaction.get(ref);
        const data = current.exists ? current.data() : undefined;
        const result = decideWrite(storedOf(data), snapshot, expected);
        if (result === 'written') {
          transaction.set(ref, {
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
              snapshot.currentPeriodEnd === null
                ? null
                : new Date(snapshot.currentPeriodEnd * 1000),
            cancelAtPeriodEnd: snapshot.cancelAtPeriodEnd,
            cancelAt: snapshot.cancelAt == null ? null : new Date(snapshot.cancelAt * 1000),
            canceledAt: snapshot.canceledAt == null ? null : new Date(snapshot.canceledAt * 1000),
            trialEnd: snapshot.trialEnd == null ? null : new Date(snapshot.trialEnd * 1000),
            created: snapshot.created == null ? null : new Date(snapshot.created * 1000),
            syncedAt: new Date(fetchedAtMs),
            revision: randomUUID(),
          });
        }
        return result;
      });
    },
  };
}
