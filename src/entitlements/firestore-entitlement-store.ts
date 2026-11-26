import type {
  FirestorePaymentStoreOptions,
  PaymentDatabase,
} from '../payments/firestore-payment-store.js';
import type { EntitlementState, EntitlementStore } from './types.js';
import { isUserId } from '../user-id.js';

const COLLECTION = /^[A-Za-z][A-Za-z0-9_-]{0,99}$/;
const CUSTOMER_ID = /^cus_[A-Za-z0-9_]{1,200}$/;
/** A customer belongs to one user; this is far more records than can name it. */
const MAX_RECORDS = 100;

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
 * the new state only when it is not older (by the time the kit started fetching it). The list of features is replaced whole, so a revoked
 * feature disappears; other fields are kept. A record of a deleted customer is emptied and marked `customerDeleted`; a newer customer of
 * the same user writes over it and lifts the mark.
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
  return {
    async apply(uid: string, state: EntitlementState) {
      if (!isUserId(uid)) throw new TypeError('not a user id');
      const ref = db.collection(collection).doc(uid);
      return db.runTransaction(async (transaction) => {
        const current = (await transaction.get(ref)).data();
        const seen = current?.['observedAt'];
        const removed = current?.['customerDeleted'] === true;
        // A deletion is final: what was fetched for that customer is old, whatever time it carries. Another customer is new state.
        if (removed && current['customerId'] === state.customerId) return 'stale';
        if (!removed && typeof seen === 'number' && seen > state.observedAt) return 'stale';
        transaction.set(
          ref,
          { ...state, features: [...state.features], ...(removed && { customerDeleted: false }) },
          { merge: true },
        );
        return 'written';
      });
    },
    async clearCustomer(customerId: string, observedAt: number) {
      if (!CUSTOMER_ID.test(customerId)) throw new TypeError('not a customer id');
      const found = await db
        .collection(collection)
        .where('customerId', '==', customerId)
        .limit(MAX_RECORDS)
        .get();
      let named = 0;
      for (const { id } of found.docs) {
        const ref = db.collection(collection).doc(id);
        const cleared = await db.runTransaction(async (transaction) => {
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
              observedAt: typeof seen === 'number' && seen > observedAt ? seen : observedAt,
            },
            { merge: true },
          );
          return true;
        });
        if (cleared) named += 1;
      }
      return named;
    },
  };
}
