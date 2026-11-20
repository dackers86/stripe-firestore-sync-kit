import type { FirestorePaymentStoreOptions, PaymentDatabase } from './firestore-payment-store.js';
import type { SessionState, SessionStore } from './types.js';

const COLLECTION = /^[A-Za-z][A-Za-z0-9_-]{0,99}$/;
const SESSION_ID = /^[A-Za-z0-9_]{1,200}$/;

/**
 * A Checkout Session store on Firestore, one document per session in `stripeCheckoutSessions` by default. One transaction reads the
 * document and writes the new state only when it is not older (by the time the kit started fetching it) and does not replace a
 * session recorded as complete: a completed session cannot expire. Writing is a merge. The database has the same small shape as the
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
  return {
    async apply(sessionId: string, state: SessionState) {
      if (!SESSION_ID.test(sessionId)) throw new TypeError('not a session id');
      const ref = db.collection(collection).doc(sessionId);
      return db.runTransaction(async (transaction) => {
        const current = (await transaction.get(ref)).data();
        if (current !== undefined) {
          const seen = current['observedAt'];
          if (typeof seen === 'number' && seen > state.observedAt) return 'stale';
          if (current['status'] === 'complete' && state.status !== 'complete') return 'stale';
        }
        transaction.set(ref, { ...state }, { merge: true });
        return 'written';
      });
    },
  };
}
