import { randomUUID } from 'node:crypto';
import type { PaymentDatabase } from '../payments/firestore-payment-store.js';
import { decideWrite, NO_RECORD, revisionOf } from './order.js';
import type { UnlinkedList, UnlinkedStore } from './unlinked-types.js';

/** A Firestore database that can also run the two reads the store makes. A `Firestore` of `firebase-admin` has this shape. */
export interface UnlinkedDatabase extends PaymentDatabase {
  collection(path: string): ReturnType<PaymentDatabase['collection']> & {
    where(
      field: string,
      op: '==',
      value: string,
    ): { limit(count: number): { get(): Promise<UnlinkedQuerySnapshot> } };
    limit(count: number): { get(): Promise<UnlinkedQuerySnapshot> };
  };
}
interface UnlinkedQuerySnapshot {
  readonly docs: readonly { readonly id: string; data(): Record<string, unknown> }[];
}

export interface FirestoreUnlinkedStoreOptions {
  /** The collection with one document per unlinked subscription. Default `stripeUnlinkedSubscriptions`. */
  readonly collection?: string;
  /** Days until `expiresAt`, the date a Firestore time-to-live policy on that field can use. Default 90. The kit never deletes an expired record itself. */
  readonly ttlDays?: number;
}

const COLLECTION = /^[A-Za-z][A-Za-z0-9_-]{0,99}$/;
const SUBSCRIPTION_ID = /^sub_[A-Za-z0-9_]{1,200}$/;
const CUSTOMER_ID = /^cus_[A-Za-z0-9_]{1,200}$/;
const DAY_MS = 86_400_000;

/**
 * An unlinked-subscription store on Firestore: `stripeUnlinkedSubscriptions/{subscriptionId}` holds the customer id, the status, the price ids, the
 * time the state was observed, `expiresAt` and `revision` (a random mark that every write changes). It is for the server only: no client rule
 * reads or writes it. `put` runs in one transaction and applies `decideWrite`, the rule of the subscription store. `expiresAt` is a date for an optional time-to-live policy; without one, a record stays until its customer is linked.
 */
export function createFirestoreUnlinkedStore(
  db: UnlinkedDatabase,
  options: FirestoreUnlinkedStoreOptions = {},
): UnlinkedStore {
  if (typeof (db as Partial<UnlinkedDatabase> | undefined)?.runTransaction !== 'function') {
    throw new TypeError('db must be a Firestore database');
  }
  const collection = options.collection ?? 'stripeUnlinkedSubscriptions';
  if (!COLLECTION.test(collection))
    throw new TypeError('collection is not a valid collection name');
  const ttlDays = options.ttlDays ?? 90;
  if (!Number.isInteger(ttlDays) || ttlDays < 1 || ttlDays > 3650) {
    throw new TypeError('ttlDays must be a whole number of days from 1 to 3650');
  }
  const asList = (snapshot: UnlinkedQuerySnapshot, limit: number): UnlinkedList => ({
    records: snapshot.docs.slice(0, limit).flatMap((doc) => {
      const data = doc.data();
      const priceIds = data['priceIds'];
      if (
        typeof data['customerId'] !== 'string' ||
        typeof data['status'] !== 'string' ||
        typeof data['observedAtMs'] !== 'number'
      )
        return [];
      return [
        {
          id: doc.id,
          customerId: data['customerId'],
          status: data['status'],
          priceIds: Array.isArray(priceIds)
            ? priceIds.filter((p): p is string => typeof p === 'string')
            : [],
          observedAtMs: data['observedAtMs'],
        },
      ];
    }),
    truncated: snapshot.docs.length > limit,
  });
  const checkedLimit = (limit: number): void => {
    if (!Number.isInteger(limit) || limit < 1)
      throw new TypeError('limit must be a positive whole number');
  };
  const refOf = (id: string) => {
    if (!SUBSCRIPTION_ID.test(id)) throw new TypeError('not a subscription id');
    return db.collection(collection).doc(id);
  };
  /** What the write rule needs of a stored document. */
  const storedOf = (data: Record<string, unknown> | undefined) => {
    if (data === undefined) return undefined;
    const at = data['observedAtMs'];
    return {
      status: typeof data['status'] === 'string' ? data['status'] : '',
      revision: revisionOf(data['revision'], typeof at === 'number' ? at : 0),
    };
  };
  return {
    async revision(subscriptionId) {
      const ref = refOf(subscriptionId);
      return db.runTransaction(async (transaction) => {
        return storedOf((await transaction.get(ref)).data())?.revision ?? NO_RECORD;
      });
    },
    async put(record, expected) {
      const ref = refOf(record.id);
      if (!CUSTOMER_ID.test(record.customerId)) throw new TypeError('not a customer id');
      return db.runTransaction(async (transaction) => {
        const result = decideWrite(storedOf((await transaction.get(ref)).data()), record, expected);
        if (result !== 'written') return result;
        transaction.set(ref, {
          customerId: record.customerId,
          status: record.status,
          priceIds: [...record.priceIds],
          observedAtMs: record.observedAtMs,
          expiresAt: new Date(record.observedAtMs + ttlDays * DAY_MS),
          revision: randomUUID(),
        });
        return result;
      });
    },
    async listForCustomer(customerId, limit) {
      checkedLimit(limit);
      if (!CUSTOMER_ID.test(customerId)) throw new TypeError('not a customer id');
      const snapshot = await db
        .collection(collection)
        .where('customerId', '==', customerId)
        .limit(limit + 1)
        .get();
      return asList(snapshot, limit);
    },
    async list(limit) {
      checkedLimit(limit);
      return asList(
        await db
          .collection(collection)
          .limit(limit + 1)
          .get(),
        limit,
      );
    },
    async remove(subscriptionId) {
      const ref = refOf(subscriptionId);
      return db.runTransaction(async (transaction) => {
        const existed = (await transaction.get(ref)).exists;
        if (existed) transaction.delete(ref);
        return existed;
      });
    },
  };
}
