import { createHash } from 'node:crypto';
import type { PaymentDatabase } from '../payments/firestore-payment-store.js';
import type { TrialStore } from './types.js';

export interface FirestoreTrialStoreOptions {
  /** The collection with one document per user and price. Default `stripeTrials`. */
  readonly collection?: string;
  /** The clock, in milliseconds since the epoch. Tests replace it. */
  readonly now?: () => number;
}

const COLLECTION = /^[A-Za-z][A-Za-z0-9_-]{0,99}$/;
const PRICE_ID = /^price_[A-Za-z0-9_]{1,200}$/;
const MAX_UID = 128;

/**
 * A trial store on Firestore: one document per user and price, so a user has the trial of a price once. The document id is a hash of the user id and the
 * price id, and the document keeps both ids, whether the trial is claimed, the id of the claim, and the time of the last change. A release of that claim marks the document as not claimed and deletes nothing. `claim` runs in one transaction that creates the document only when there is none,
 * so two sessions that start at the same time end with one winner. The record is for the server only: no client rule reads it.
 */
export function createFirestoreTrialStore(
  db: PaymentDatabase,
  options: FirestoreTrialStoreOptions = {},
): TrialStore {
  if (typeof (db as Partial<PaymentDatabase> | undefined)?.runTransaction !== 'function') {
    throw new TypeError('db must be a Firestore database');
  }
  const collection = options.collection ?? 'stripeTrials';
  if (!COLLECTION.test(collection))
    throw new TypeError('collection is not a valid collection name');
  const now = options.now ?? Date.now;
  const refOf = (uid: string, priceId: string) => {
    if (typeof uid !== 'string' || uid === '' || uid.length > MAX_UID)
      throw new TypeError('not a user id');
    if (typeof priceId !== 'string' || !PRICE_ID.test(priceId))
      throw new TypeError('not a price id');
    return db
      .collection(collection)
      .doc(createHash('sha256').update(`${uid}\n${priceId}`).digest('hex'));
  };
  return {
    async claim(uid, priceId, claimId) {
      if (typeof claimId !== 'string' || claimId === '') throw new TypeError('not a claim id');
      const ref = refOf(uid, priceId);
      return db.runTransaction(async (transaction) => {
        const existing = await transaction.get(ref);
        if (existing.exists && existing.data()?.['claimed'] !== false) return false;
        transaction.set(ref, { uid, priceId, claimed: true, claimId, claimedAt: now() });
        return true;
      });
    },
    async releaseClaim(uid, priceId, claimId) {
      const ref = refOf(uid, priceId);
      await db.runTransaction(async (transaction) => {
        const data = (await transaction.get(ref)).data();
        if (data === undefined || data['claimed'] === false) return;
        const held = typeof data['claimId'] === 'string' ? data['claimId'] : undefined;
        if (held !== claimId) return; // another claim: it is not this caller's to free
        transaction.set(ref, { uid, priceId, claimed: false, claimedAt: now() });
      });
    },
  };
}
