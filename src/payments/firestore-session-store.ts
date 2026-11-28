import { randomUUID } from 'node:crypto';
import { decideRevision, NO_RECORD, revisionOf } from '../revision.js';
import type { FirestorePaymentStoreOptions, PaymentDatabase } from './firestore-payment-store.js';
import type { SessionStore } from './types.js';

const COLLECTION = /^[A-Za-z][A-Za-z0-9_-]{0,99}$/;
const SESSION_ID = /^[A-Za-z0-9_]{1,200}$/;

/**
 * A Checkout Session store on Firestore, one document per session in `stripeCheckoutSessions` by default. One transaction reads the
 * document and writes the new state only on the revision read before the fetch (see `decideRevision`), and does not replace a
 * session recorded as complete with an expired one: a completed session cannot expire. Writing is a merge, and each write sets a new `revision`. The database has the same small shape as the
 * one the payment store uses.
 */
export function createFirestoreSessionStore(
  db: PaymentDatabase,
  options: FirestorePaymentStoreOptions = {},
): SessionStore {
  if (typeof (db as Partial<PaymentDatabase> | undefined)?.runTransaction !== 'function') {
    throw new TypeError('db must be a Firestore database');
  }
  const collection = options.collection ?? 'stripeCheckoutSessions';
  if (!COLLECTION.test(collection))
    throw new TypeError('collection is not a valid collection name');
  const refOf = (id: string) => {
    if (!SESSION_ID.test(id)) throw new TypeError('not a session id');
    return db.collection(collection).doc(id);
  };
  /** What the write rule needs of a stored document. */
  const storedOf = (data: Record<string, unknown> | undefined) => {
    if (data === undefined) return undefined;
    const status = data['status'];
    const at = data['observedAt'];
    return {
      final: status === 'complete',
      revision: revisionOf(data['revision'], typeof at === 'number' ? at : 0),
    };
  };
  return {
    async revision(sessionId) {
      const ref = refOf(sessionId);
      return db.runTransaction(async (transaction) => {
        return storedOf((await transaction.get(ref)).data())?.revision ?? NO_RECORD;
      });
    },
    async apply(sessionId, state, expected) {
      const ref = refOf(sessionId);
      return db.runTransaction(async (transaction) => {
        const stored = storedOf((await transaction.get(ref)).data());
        const result = decideRevision(stored, state.status === 'complete', expected);
        if (result !== 'written') return result === 'final' ? 'stale' : result;
        transaction.set(ref, { ...state, revision: randomUUID() }, { merge: true });
        return result;
      });
    },
  };
}
