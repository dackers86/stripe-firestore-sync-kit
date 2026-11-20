import type {
  FirestorePaymentStoreOptions,
  PaymentDatabase,
} from '../payments/firestore-payment-store.js';
import type { EntitlementState, EntitlementStore } from './types.js';

const COLLECTION = /^[A-Za-z][A-Za-z0-9_-]{0,99}$/;
/** A Firebase user id: Firestore document ids cannot hold a slash and must not be `.` or `..`. */
const USER_ID = /^[A-Za-z0-9_.:@-]{1,128}$/;

/**
 * An entitlement store on Firestore, one document per user in `stripeEntitlements` by default. One transaction reads the document and writes
 * the new state only when it is not older (by the time the kit started fetching it). The list of features is replaced whole, so a revoked
 * feature disappears; other fields are kept. The database has the same small shape as the one the payment store uses.
 */
export function createFirestoreEntitlementStore(
  db: PaymentDatabase,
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
      if (!USER_ID.test(uid) || uid === '.' || uid === '..') throw new TypeError('not a user id');
      const ref = db.collection(collection).doc(uid);
      return db.runTransaction(async (transaction) => {
        const current = (await transaction.get(ref)).data();
        const seen = current?.['observedAt'];
        if (typeof seen === 'number' && seen > state.observedAt) return 'stale';
        transaction.set(ref, { ...state, features: [...state.features] }, { merge: true });
        return 'written';
      });
    },
  };
}
