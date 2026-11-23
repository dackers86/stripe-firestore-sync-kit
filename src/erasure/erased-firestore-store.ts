import { createHmac } from 'node:crypto';
import type { PaymentDatabase } from '../payments/firestore-payment-store.js';
import type { ErasedUserStore } from './erased-types.js';

export interface FirestoreErasedStoreOptions {
  /**
   * Required. The secret that names the documents: the id of a mark is an HMAC-SHA256 of the user id under this key, so that a mark cannot be tied to a
   * person without the key (a plain hash of a guessable id could be). At least 16 characters; pass it from a secret, never store it in Firestore or in code.
   * A different key finds none of the marks written under another: to rotate it, pass the old key in `previousKeys` (see below).
   */
  readonly key: string;
  /**
   * Optional. Earlier keys, newest first. A mark written under one of them still counts, and is written again under `key` when it is seen, so a key can be
   * rotated without losing a mark. Drop an old key only after every mark that matters has been seen once, or has been written again with `mark`.
   */
  readonly previousKeys?: readonly string[];
  /** The collection with one document per erased user. Default `stripeErasedUsers`. */
  readonly collection?: string;
  /** The clock, in milliseconds since the epoch. Tests replace it. */
  readonly now?: () => number;
}

const COLLECTION = /^[A-Za-z][A-Za-z0-9_-]{0,99}$/;
const MAX_UID = 128;
const MIN_KEY = 16;

/**
 * An erased-user store on Firestore: `stripeErasedUsers/{keyed hash of the user id}` holds `erased` (true or false) and the time of the last change, and no
 * user id. `clear` sets the flag to false and deletes nothing. The collection is for the server only: no client rule reads or writes it.
 */
export function createFirestoreErasedStore(
  db: PaymentDatabase,
  options: FirestoreErasedStoreOptions,
): ErasedUserStore {
  if (typeof (db as Partial<PaymentDatabase> | undefined)?.runTransaction !== 'function') {
    throw new TypeError('db must be a Firestore database');
  }
  const collection = options.collection ?? 'stripeErasedUsers';
  if (!COLLECTION.test(collection))
    throw new TypeError('collection is not a valid collection name');
  const keyOf = (value: unknown): string => {
    if (typeof value !== 'string' || value.length < MIN_KEY) {
      throw new TypeError(`key must be a string of at least ${String(MIN_KEY)} characters`);
    }
    return value;
  };
  const key = keyOf(options.key);
  const given: unknown = options.previousKeys;
  if (given !== undefined && !Array.isArray(given)) {
    throw new TypeError('previousKeys must be a list of keys');
  }
  const previous = ((given ?? []) as unknown[]).map(keyOf);
  const now = options.now ?? Date.now;
  const refUnder = (secret: string, uid: string) => {
    if (typeof uid !== 'string' || uid === '' || uid.length > MAX_UID)
      throw new TypeError('not a user id');
    return db.collection(collection).doc(createHmac('sha256', secret).update(uid).digest('hex'));
  };
  const refOf = (uid: string) => refUnder(key, uid);
  const flagOf = (ref: ReturnType<typeof refOf>) =>
    db.runTransaction(
      async (transaction) => (await transaction.get(ref)).data()?.['erased'] === true,
    );
  const existsAt = (ref: ReturnType<typeof refOf>) =>
    db.runTransaction(async (transaction) => (await transaction.get(ref)).exists);
  const set = async (ref: ReturnType<typeof refOf>, erased: boolean): Promise<void> => {
    await db.runTransaction((transaction) => {
      transaction.set(ref, { erased, changedAt: now() });
      return Promise.resolve();
    });
  };
  return {
    async isErased(uid) {
      if (await flagOf(refOf(uid))) return true;
      for (const old of previous) {
        if (await flagOf(refUnder(old, uid))) {
          await set(refOf(uid), true); // written again under the current key
          return true;
        }
      }
      return false;
    },
    async mark(uid) {
      await set(refOf(uid), true);
    },
    async clear(uid) {
      for (const secret of [key, ...previous]) {
        const ref = refUnder(secret, uid);
        if (await existsAt(ref)) await set(ref, false);
      }
    },
  };
}
