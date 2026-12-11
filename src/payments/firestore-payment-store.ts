import { randomUUID } from 'node:crypto';
import { decideRevision, NO_RECORD, revisionOf } from '../revision.js';
import type { PaymentStore } from './types.js';

/*
 * The smallest part of a Firestore database that the payment store uses. A `Firestore` instance from `firebase-admin` has this shape,
 * so the package never imports `firebase-admin` itself: the caller passes in a database it already created.
 */
export interface PaymentDocumentRef {
  readonly id: string;
  /** A Firestore document reference has it: a read outside a transaction, which takes no lock. A store uses it for a read that needs no lock, when it is there. */
  get?(): Promise<PaymentSnapshot>;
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
 * A payment store on Firestore. One transaction reads the document and writes the new state only on the revision read before the fetch, and
 * never over a finished payment with an unfinished state (see `decideRevision`). Writing is a merge, so flags that other events add stay; each
 * write of the payment sets a new `revision`, and the flags leave it as it is.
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
  const refOf = (id: string) => {
    if (!PAYMENT_ID.test(id)) throw new TypeError('not a payment id');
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
    async revision(paymentIntentId) {
      const ref = refOf(paymentIntentId);
      return db.runTransaction(async (transaction) => {
        return storedOf((await transaction.get(ref)).data())?.revision ?? NO_RECORD;
      });
    },
    async apply(paymentIntentId, state, expected) {
      const ref = refOf(paymentIntentId);
      return db.runTransaction(async (transaction) => {
        const stored = storedOf((await transaction.get(ref)).data());
        const result = decideRevision(stored, FINAL.has(state.status), expected);
        if (result !== 'written') return result === 'final' ? 'stale' : result;
        transaction.set(ref, { ...state, revision: randomUUID() }, { merge: true });
        return result;
      });
    },
  };
}
