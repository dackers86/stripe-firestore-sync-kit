import type {
  FirestorePaymentStoreOptions,
  PaymentDatabase,
} from '../payments/firestore-payment-store.js';
import type { CustomerRecordState, CustomerRecordStore, TaxIdsState } from './types.js';

const taxIdsFields = (state: TaxIdsState | undefined): Record<string, unknown> =>
  state === undefined ? {} : { ...state, taxIds: state.taxIds.map((t) => ({ ...t })) };

const COLLECTION = /^[A-Za-z][A-Za-z0-9_-]{0,99}$/;
const CUSTOMER_ID = /^cus_[A-Za-z0-9_]{1,200}$/;

/**
 * A customer record store on Firestore, one document per Stripe customer in `stripeCustomerRecords` by default. One transaction reads the
 * document and writes the new state only when it is not older (by the time the kit started fetching it) and does not bring a deleted customer back.
 * Writing is a merge, so fields that other code sets are kept. This is not the user-to-customer mapping, which is closed to clients: a signed-in
 * client may read its own record. The database has the same small shape as the one the payment store uses.
 */
export function createFirestoreCustomerRecordStore(
  db: PaymentDatabase,
  options: FirestorePaymentStoreOptions = {},
): CustomerRecordStore {
  if (typeof (db as Partial<PaymentDatabase> | undefined)?.runTransaction !== 'function') {
    throw new TypeError('db must be a Firestore database');
  }
  const collection = options.collection ?? 'stripeCustomerRecords';
  if (!COLLECTION.test(collection))
    throw new TypeError('collection is not a valid collection name');
  const refOf = (customerId: string) => {
    if (!CUSTOMER_ID.test(customerId)) throw new TypeError('not a customer id');
    return db.collection(collection).doc(customerId);
  };
  return {
    async apply(customerId: string, state: CustomerRecordState, taxIds?: TaxIdsState) {
      const ref = refOf(customerId);
      return db.runTransaction(async (transaction) => {
        const current = (await transaction.get(ref)).data();
        if (current?.['deleted'] === true) return 'stale';
        const seen = current?.['observedAt'];
        const customerStale = typeof seen === 'number' && seen > state.observedAt;
        const seenTax = current?.['taxIdsObservedAt'];
        const taxStale =
          taxIds === undefined ||
          (typeof seenTax === 'number' && seenTax > taxIds.taxIdsObservedAt);
        if (customerStale && taxStale) return 'stale';
        transaction.set(
          ref,
          {
            ...(customerStale ? {} : { ...state }),
            ...(taxStale ? {} : taxIdsFields(taxIds)),
          },
          { merge: true },
        );
        return 'written';
      });
    },
    async applyTaxIds(customerId: string, state: TaxIdsState) {
      const ref = refOf(customerId);
      return db.runTransaction(async (transaction) => {
        const current = (await transaction.get(ref)).data();
        if (current === undefined) return 'absent';
        if (current['deleted'] === true) return 'stale';
        const seen = current['taxIdsObservedAt'];
        if (typeof seen === 'number' && seen > state.taxIdsObservedAt) return 'stale';
        transaction.set(ref, taxIdsFields(state), { merge: true });
        return 'written';
      });
    },
    async markDeleted(customerId: string, observedAt: number) {
      const ref = refOf(customerId);
      return db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        const current = snapshot.data();
        if (current === undefined) return 'absent';
        const seen = current['observedAt'];
        if (typeof seen === 'number' && seen > observedAt) return 'stale';
        transaction.set(ref, { deleted: true, taxExempt: null, observedAt }, { merge: true });
        return 'written';
      });
    },
  };
}
