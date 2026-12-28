import type {
  FirestorePaymentStoreOptions,
  PaymentDatabase,
} from '../payments/firestore-payment-store.js';
import { randomUUID } from 'node:crypto';
import { NO_RECORD, revisionOf } from '../revision.js';
import type { EntitlementState, EntitlementStore } from './types.js';
import { isUserId } from '../user-id.js';

const COLLECTION = /^[A-Za-z][A-Za-z0-9_-]{0,99}$/;
const CUSTOMER_ID = /^cus_[A-Za-z0-9_]{1,200}$/;
/** A customer belongs to one user, so this is far more records than should name it. More is an error, never a partial success. */
const MAX_RECORDS = 10_000;
/** How many records are emptied at the same time. */
const BATCH = 100;

/** The part of a Firestore database the store uses: what the payment store uses, and a query for the records of one customer. */
export interface EntitlementDatabase extends PaymentDatabase {
  collection(path: string): ReturnType<PaymentDatabase['collection']> & {
    where(
      field: string,
      op: '==',
      value: string,
    ): { limit(count: number): { get(): Promise<{ readonly docs: readonly { id: string }[] }> } };
  };
}

/**
 * An entitlement store on Firestore, one document per user in `stripeEntitlements` by default. One transaction reads the document and writes
 * the new state only when the document still has the revision read before the fetch (`revision`, a random mark that every write changes), so no
 * clock is compared. The list of features is replaced whole, so a revoked feature disappears; other fields are kept. A record of a deleted
 * customer is emptied and marked `customerDeleted`; a later customer of the same user writes over it and lifts the mark.
 */
export function createFirestoreEntitlementStore(
  db: EntitlementDatabase,
  options: FirestorePaymentStoreOptions = {},
): EntitlementStore {
  if (typeof (db as Partial<PaymentDatabase> | undefined)?.runTransaction !== 'function') {
    throw new TypeError('db must be a Firestore database');
  }
  const collection = options.collection ?? 'stripeEntitlements';
  if (!COLLECTION.test(collection))
    throw new TypeError('collection is not a valid collection name');
  const refOf = (uid: string) => {
    if (!isUserId(uid)) throw new TypeError('not a user id');
    return db.collection(collection).doc(uid);
  };
  const revisionOfData = (data: Record<string, unknown> | undefined): string => {
    if (data === undefined) return NO_RECORD;
    const at = data['observedAt'];
    return revisionOf(data['revision'], typeof at === 'number' ? at : 0);
  };
  return {
    async revision(uid: string) {
      const ref = refOf(uid);
      return db.runTransaction(async (transaction) =>
        revisionOfData((await transaction.get(ref)).data()),
      );
    },
    async apply(uid: string, state: EntitlementState, expected: string) {
      const ref = refOf(uid);
      return db.runTransaction(async (transaction) => {
        const current = (await transaction.get(ref)).data();
        const removed = current?.['customerDeleted'] === true;
        // A deletion is final: what was fetched for that customer is old. Another customer of the same user is new state.
        if (removed && current['customerId'] === state.customerId) return 'stale';
        if (revisionOfData(current) !== expected) return 'conflict';
        transaction.set(
          ref,
          {
            ...state,
            features: [...state.features],
            revision: randomUUID(),
            ...(removed && { customerDeleted: false }),
            ...(current?.['customerMoved'] === true && { customerMoved: false }),
          },
          { merge: true },
        );
        return 'written';
      });
    },
    async holdersOf(customerId: string, exceptUid: string) {
      if (!CUSTOMER_ID.test(customerId)) throw new TypeError('not a customer id');
      if (!isUserId(exceptUid)) throw new TypeError('not a user id');
      const found = await db
        .collection(collection)
        .where('customerId', '==', customerId)
        .limit(MAX_RECORDS + 1)
        .get();
      if (found.docs.length > MAX_RECORDS) {
        throw new Error('too many records name the customer to read them all');
      }
      const holders: { uid: string; revision: string }[] = [];
      for (const { id } of found.docs) {
        if (id === exceptUid || !isUserId(id)) continue;
        const data = await db.runTransaction(async (transaction) =>
          (await transaction.get(db.collection(collection).doc(id))).data(),
        );
        // a record emptied for this customer already, or moved on to another, has nothing left to release
        if (data?.['customerId'] !== customerId || data['customerMoved'] === true) continue;
        holders.push({ uid: id, revision: revisionOfData(data) });
      }
      return holders;
    },
    async release(uid: string, customerId: string, expected: string, observedAt: number) {
      if (!CUSTOMER_ID.test(customerId)) throw new TypeError('not a customer id');
      const ref = refOf(uid);
      return db.runTransaction(async (transaction) => {
        const current = (await transaction.get(ref)).data();
        if (current?.['customerId'] !== customerId) return 'conflict';
        if (revisionOfData(current) !== expected) return 'conflict';
        const seen = current['observedAt'];
        transaction.set(
          ref,
          {
            features: [],
            truncated: false,
            customerMoved: true,
            revision: randomUUID(),
            observedAt: typeof seen === 'number' && seen > observedAt ? seen : observedAt,
          },
          { merge: true },
        );
        return 'released';
      });
    },
    async clearCustomer(customerId: string, observedAt: number) {
      if (!CUSTOMER_ID.test(customerId)) throw new TypeError('not a customer id');
      // one record more than the bound is asked for, so that "there may be more" can be told from "that was all"
      const found = await db
        .collection(collection)
        .where('customerId', '==', customerId)
        .limit(MAX_RECORDS + 1)
        .get();
      const clear = (id: string): Promise<boolean> => {
        const ref = db.collection(collection).doc(id);
        return db.runTransaction(async (transaction) => {
          const current = (await transaction.get(ref)).data();
          // the record may have passed to another customer, or been removed, since the query
          if (current?.['customerId'] !== customerId) return false;
          const seen = current['observedAt'];
          transaction.set(
            ref,
            {
              features: [],
              truncated: false,
              customerDeleted: true,
              revision: randomUUID(),
              observedAt: typeof seen === 'number' && seen > observedAt ? seen : observedAt,
            },
            { merge: true },
          );
          return true;
        });
      };
      let named = 0;
      const records = found.docs.slice(0, MAX_RECORDS);
      for (let start = 0; start < records.length; start += BATCH) {
        // a failed write rejects here; emptying a record again changes nothing, so the retry starts over
        const done = await Promise.all(
          records.slice(start, start + BATCH).map(({ id }) => clear(id)),
        );
        named += done.filter(Boolean).length;
      }
      if (found.docs.length > MAX_RECORDS) {
        throw new Error('too many records name the customer to empty them all');
      }
      return named;
    },
  };
}
