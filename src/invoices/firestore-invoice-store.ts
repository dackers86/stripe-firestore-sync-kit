import type { PaymentDatabase } from '../payments/firestore-payment-store.js';
import type { InvoiceState, InvoiceStore } from './types.js';

export interface FirestoreInvoiceStoreOptions {
  /** The collection that holds one document per invoice. Default `stripeInvoices`. */
  readonly collection?: string;
}

const COLLECTION = /^[A-Za-z][A-Za-z0-9_-]{0,99}$/;
const INVOICE_ID = /^[A-Za-z0-9_]{1,200}$/;
/** An invoice in one of these states is finished. An earlier state never replaces it. */
const FINAL = new Set(['paid', 'void']);

/**
 * An invoice store on Firestore. One transaction reads the document and writes the new state only when it is not older (by the time
 * the kit started fetching it) and does not undo a paid or void invoice. Writing is a merge. The database has the same small shape
 * as the one the payment store uses, so the same `firebase-admin` instance fits.
 */
export function createFirestoreInvoiceStore(
  db: PaymentDatabase,
  options: FirestoreInvoiceStoreOptions = {},
): InvoiceStore {
  if (typeof (db as Partial<PaymentDatabase> | undefined)?.runTransaction !== 'function') {
    throw new TypeError('db must be a Firestore database');
  }
  const collection = options.collection ?? 'stripeInvoices';
  if (!COLLECTION.test(collection))
    throw new TypeError('collection is not a valid collection name');
  return {
    async apply(invoiceId: string, state: InvoiceState) {
      if (!INVOICE_ID.test(invoiceId)) throw new TypeError('not an invoice id');
      const ref = db.collection(collection).doc(invoiceId);
      return db.runTransaction(async (transaction) => {
        const current = (await transaction.get(ref)).data();
        if (current !== undefined) {
          const seen = current['observedAt'];
          if (typeof seen === 'number' && seen > state.observedAt) return 'stale';
          const was = current['status'];
          if (typeof was === 'string' && FINAL.has(was) && !FINAL.has(state.status)) return 'stale';
        }
        transaction.set(ref, { ...state }, { merge: true });
        return 'written';
      });
    },
  };
}
