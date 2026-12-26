import { createHash } from 'node:crypto';
import type { PaymentDatabase } from '../payments/firestore-payment-store.js';
import type { ListableCustomerStore, RemovableCustomerStore } from './types.js';

export interface FirestoreCustomerStoreOptions {
  /** The collection with one document per user. Default `stripeCustomers`. */
  readonly collection?: string;
  /** The clock, in milliseconds since the epoch. Tests replace it. */
  readonly now?: () => number;
}

/** The part of a Firestore collection that listing reads: in document id order, a page after a document id (as `orderBy('__name__')` does). */
interface MappingOrdered {
  startAfter(id: string): MappingOrdered;
  limit(count: number): {
    get(): Promise<{
      readonly docs: readonly { readonly id: string; data(): Record<string, unknown> }[];
    }>;
  };
}

/** How many mappings one read of the listing takes. */
const PAGE = 300;

const COLLECTION = /^[A-Za-z][A-Za-z0-9_-]{0,99}$/;
const CUSTOMER_ID = /^cus_[A-Za-z0-9_]{1,200}$/;
const MAX_UID = 128;

/**
 * A customer store on Firestore: the mapping from a Firebase user id to a Stripe customer id, one document per user. The document id is a hash
 * of the user id, because a user id may hold characters that a document id cannot; the document keeps the user id, the customer id and the time it
 * was recorded. `putIfAbsent` runs in one transaction: it reads the document and creates it only when there is none, so two first checkouts for one
 * user at the same time end with one recorded customer, the first writer's, and both answer it. The mapping is for the server only: no client rule
 * reads it. The database has the same small shape as the one the payment store uses.
 */
export function createFirestoreCustomerStore(
  db: PaymentDatabase,
  options: FirestoreCustomerStoreOptions = {},
): RemovableCustomerStore & ListableCustomerStore {
  if (typeof (db as Partial<PaymentDatabase> | undefined)?.runTransaction !== 'function') {
    throw new TypeError('db must be a Firestore database');
  }
  const collection = options.collection ?? 'stripeCustomers';
  if (!COLLECTION.test(collection))
    throw new TypeError('collection is not a valid collection name');
  const now = options.now ?? Date.now;
  const refOf = (uid: string) => {
    if (typeof uid !== 'string' || uid === '' || uid.length > MAX_UID)
      throw new TypeError('not a user id');
    return db.collection(collection).doc(createHash('sha256').update(uid).digest('hex'));
  };
  return {
    async get(uid) {
      const ref = refOf(uid);
      const data = await db.runTransaction(async (transaction) =>
        (await transaction.get(ref)).data(),
      );
      const id = data?.['customerId'];
      return typeof id === 'string' ? id : undefined;
    },
    async putIfAbsent(uid, customerId) {
      const ref = refOf(uid);
      if (!CUSTOMER_ID.test(customerId)) throw new TypeError('not a customer id');
      return db.runTransaction(async (transaction) => {
        const existing = (await transaction.get(ref)).data()?.['customerId'];
        if (typeof existing === 'string') return existing;
        transaction.set(ref, { uid, customerId, recordedAt: now() });
        return customerId;
      });
    },
    async replace(uid, oldId, newId) {
      const ref = refOf(uid);
      if (!CUSTOMER_ID.test(newId)) throw new TypeError('not a customer id');
      return db.runTransaction(async (transaction) => {
        const existing = (await transaction.get(ref)).data()?.['customerId'];
        if (existing !== oldId) return typeof existing === 'string' ? existing : undefined;
        transaction.set(ref, { uid, customerId: newId, recordedAt: now() });
        return newId;
      });
    },
    async *listMappings(options) {
      const collectionRef = db.collection(collection) as unknown as {
        orderBy?: (field: '__name__') => MappingOrdered;
      };
      if (typeof collectionRef.orderBy !== 'function')
        throw new TypeError('db cannot list a collection');
      let after: string | undefined = options?.startAfter;
      for (;;) {
        const ordered = collectionRef.orderBy('__name__');
        const page = await (after === undefined ? ordered : ordered.startAfter(after))
          .limit(PAGE)
          .get();
        for (const doc of page.docs) {
          const data = doc.data();
          const uid = data['uid'];
          const customerId = data['customerId'];
          if (typeof uid === 'string' && typeof customerId === 'string')
            yield { uid, customerId, cursor: doc.id };
        }
        const last = page.docs[page.docs.length - 1];
        if (page.docs.length < PAGE || last === undefined) return;
        after = last.id;
      }
    },
    async remove(uid) {
      const ref = refOf(uid);
      return db.runTransaction(async (transaction) => {
        const existed = (await transaction.get(ref)).exists;
        if (existed) transaction.delete(ref);
        return existed;
      });
    },
  };
}
