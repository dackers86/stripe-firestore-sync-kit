import { randomUUID } from 'node:crypto';
import { decideRevision, NO_RECORD, revisionOf } from '../revision.js';
import type { PaymentDatabase } from '../payments/firestore-payment-store.js';
import type { InvoiceStore } from './types.js';

export interface FirestoreInvoiceStoreOptions {
  /** The collection that holds one document per invoice. Default `stripeInvoices`. */
  readonly collection?: string;
}

const COLLECTION = /^[A-Za-z][A-Za-z0-9_-]{0,99}$/;
const INVOICE_ID = /^[A-Za-z0-9_]{1,200}$/;
/** An invoice in one of these states is finished. An earlier state never replaces it. */
const FINAL = new Set(['paid', 'void']);

/**
 * An invoice store on Firestore. One transaction reads the document and writes the new state only on the revision read before the fetch,
 * and does not undo a paid or void invoice. Writing is a merge. A preview that no longer applies is deleted on the same rule. The database has the same small shape
 * as the one the payment store uses, so the same `firebase-admin` instance fits.
 */
export function createFirestoreInvoiceStore(
  db: PaymentDatabase,
  options: FirestoreInvoiceStoreOptions = {},
): Required<InvoiceStore> {
  if (typeof (db as Partial<PaymentDatabase> | undefined)?.runTransaction !== 'function') {
    throw new TypeError('db must be a Firestore database');
  }
  const collection = options.collection ?? 'stripeInvoices';
  if (!COLLECTION.test(collection))
    throw new TypeError('collection is not a valid collection name');
  const refOf = (id: string) => {
    if (!INVOICE_ID.test(id)) throw new TypeError('not an invoice id');
    return db.collection(collection).doc(id);
  };
  /** What the write rule needs of a stored document. */
  const storedOf = (data: Record<string, unknown> | undefined) => {
    if (data === undefined) return undefined;
    const status = data['status'];
    const at = data['observedAt'];
    return {
      final: typeof status === 'string' && FINAL.has(status),
      revision: revisionOf(data['revision'], typeof at === 'number' ? at : 0),
    };
  };
  return {
    async revision(invoiceId) {
      const ref = refOf(invoiceId);
      return db.runTransaction(async (transaction) => {
        return storedOf((await transaction.get(ref)).data())?.revision ?? NO_RECORD;
      });
    },
    async apply(invoiceId, state, expected) {
      const ref = refOf(invoiceId);
      return db.runTransaction(async (transaction) => {
        const data = (await transaction.get(ref)).data();
        const stored = storedOf(data);
        const result = decideRevision(stored, FINAL.has(state.status), expected);
        if (result !== 'written') return result === 'final' ? 'stale' : result;
        const { keepPaymentAction, ...fields } = state;
        // The flag stays as stored when the state says so and a flag is stored; a merge write leaves out a field that is not given.
        const keep =
          keepPaymentAction === true && typeof data?.['paymentActionRequired'] === 'boolean';
        const write = keep
          ? Object.fromEntries(
              Object.entries(fields).filter(([k]) => k !== 'paymentActionRequired'),
            )
          : fields;
        transaction.set(ref, { ...write, revision: randomUUID() }, { merge: true });
        return result;
      });
    },
    async removePreview(invoiceId, expected) {
      const ref = refOf(invoiceId);
      return db.runTransaction(async (transaction) => {
        const data = (await transaction.get(ref)).data();
        if (data === undefined) return 'absent';
        if (data['status'] !== 'upcoming') return 'stale';
        if (storedOf(data)?.revision !== expected) return 'conflict';
        transaction.delete(ref);
        return 'removed';
      });
    },
  };
}
