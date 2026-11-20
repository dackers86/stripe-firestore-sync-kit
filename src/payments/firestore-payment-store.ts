import type { PaymentState, PaymentStore } from './types.js';

/*
 * The smallest part of a Firestore database that the payment store uses. A `Firestore` instance from `firebase-admin` has this shape,
 * so the package never imports `firebase-admin` itself: the caller passes in a database it already created.
 */
export interface PaymentDocumentRef {
  readonly id: string;
}
export interface PaymentSnapshot {
  readonly exists: boolean;
  data(): Record<string, unknown> | undefined;
}
export interface PaymentTransaction {
  get(ref: PaymentDocumentRef): Promise<PaymentSnapshot>;
  /** With `{ merge: true }` the fields that are not in `data` stay as they were; without it Firestore replaces the whole document. */
  set(
    ref: PaymentDocumentRef,
    data: Record<string, unknown>,
    options?: { readonly merge: boolean },
  ): unknown;
  /** Deletes the document when the transaction commits. */
  delete(ref: PaymentDocumentRef): unknown;
}
export interface PaymentDatabase {
  collection(path: string): { doc(id: string): PaymentDocumentRef };
  runTransaction<T>(update: (transaction: PaymentTransaction) => Promise<T>): Promise<T>;
}

export interface FirestorePaymentStoreOptions {
  /** The collection that holds one document per payment. Default `stripePayments`. */
  readonly collection?: string;
}

const COLLECTION = /^[A-Za-z][A-Za-z0-9_-]{0,99}$/;
const PAYMENT_ID = /^[A-Za-z0-9_]{1,200}$/;
/** A payment in one of these states is finished. An earlier state never replaces it. */
const FINAL = new Set(['succeeded', 'canceled']);

/**
 * A payment store on Firestore. One transaction reads the document and writes the new state only when it is not older (by the time
 * the kit started fetching it) and does not undo a finished payment. Writing is a merge, so flags that other events add stay.
 */
export function createFirestorePaymentStore(
  db: PaymentDatabase,
  options: FirestorePaymentStoreOptions = {},
): PaymentStore {
  if (typeof (db as Partial<PaymentDatabase> | undefined)?.runTransaction !== 'function') {
    throw new TypeError('db must be a Firestore database');
  }
  const collection = options.collection ?? 'stripePayments';
  if (!COLLECTION.test(collection))
    throw new TypeError('collection is not a valid collection name');
  return {
    async apply(paymentIntentId: string, state: PaymentState) {
      if (!PAYMENT_ID.test(paymentIntentId)) throw new TypeError('not a payment id');
      const ref = db.collection(collection).doc(paymentIntentId);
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
