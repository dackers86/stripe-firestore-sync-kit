import { createHash } from 'node:crypto';
import type { PaymentDatabase } from '../payments/firestore-payment-store.js';
import type { ErasedUserStore } from './erased-types.js';

export interface FirestoreErasedStoreOptions {
  /** The collection with one document per erased user. Default `stripeErasedUsers`. */
  readonly collection?: string;
  /** The clock, in milliseconds since the epoch. Tests replace it. */
  readonly now?: () => number;
}

const COLLECTION = /^[A-Za-z][A-Za-z0-9_-]{0,99}$/;
const MAX_UID = 128;

/**
 * An erased-user store on Firestore: `stripeErasedUsers/{hash of the user id}` holds `erased` (true or false) and the time of the last change, and no
 * user id. `clear` sets the flag to false and deletes nothing. The collection is for the server only: no client rule reads or writes it.
 */
export function createFirestoreErasedStore(
  db: PaymentDatabase,
  options: FirestoreErasedStoreOptions = {},
): ErasedUserStore {
  if (typeof (db as Partial<PaymentDatabase> | undefined)?.runTransaction !== 'function') {
    throw new TypeError('db must be a Firestore database');
  }
  const collection = options.collection ?? 'stripeErasedUsers';
  if (!COLLECTION.test(collection))
    throw new TypeError('collection is not a valid collection name');
  const now = options.now ?? Date.now;
  const refOf = (uid: string) => {
    if (typeof uid !== 'string' || uid === '' || uid.length > MAX_UID)
      throw new TypeError('not a user id');
    return db.collection(collection).doc(createHash('sha256').update(uid).digest('hex'));
  };
  const write = async (uid: string, erased: boolean): Promise<void> => {
    const ref = refOf(uid);
    await db.runTransaction((transaction) => {
      transaction.set(ref, { erased, changedAt: now() });
      return Promise.resolve();
    });
  };
  return {
    async isErased(uid) {
      const ref = refOf(uid);
      const data = await db.runTransaction(async (transaction) =>
        (await transaction.get(ref)).data(),
      );
      return data?.['erased'] === true;
    },
    mark: async (uid) => {
      await write(uid, true);
    },
    async clear(uid) {
      const ref = refOf(uid);
      const exists = await db.runTransaction(
        async (transaction) => (await transaction.get(ref)).exists,
      );
      if (exists) await write(uid, false);
    },
  };
}
