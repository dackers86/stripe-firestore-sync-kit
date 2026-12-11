import { randomUUID } from 'node:crypto';
import type { PaymentDatabase } from '../payments/firestore-payment-store.js';
import { NO_RECORD, decideRevision, revisionOf } from '../revision.js';
import type { CatalogueStore, PriceState, ProductState, Tombstone } from './types.js';

export interface FirestoreCatalogueStoreOptions {
  /** The collection with one document per product. Default `stripeProducts`. */
  readonly productsCollection?: string;
  /** The collection with one document per price. Default `stripePrices`. */
  readonly pricesCollection?: string;
}

const COLLECTION = /^[A-Za-z][A-Za-z0-9_-]{0,99}$/;
const DOC_ID = /^[A-Za-z0-9_]{1,200}$/;

/**
 * A catalogue store on Firestore: one document per product and one per price. A product is written in one transaction that checks the document
 * still has the revision read before the fetch (`revision`, a random mark that every write changes), so no clock is compared; a document written
 * by an earlier version, with no mark, has the revision of its fetch time. A product that Stripe no longer has is written as a tombstone
 * (inactive and deleted) over the fields it had, and never comes back. Writes merge, so fields other code adds are kept. The database has the
 * same small shape as the one the payment store uses.
 */
export function createFirestoreCatalogueStore(
  db: PaymentDatabase,
  options: FirestoreCatalogueStoreOptions = {},
): CatalogueStore {
  if (typeof (db as Partial<PaymentDatabase> | undefined)?.runTransaction !== 'function') {
    throw new TypeError('db must be a Firestore database');
  }
  const products = options.productsCollection ?? 'stripeProducts';
  const prices = options.pricesCollection ?? 'stripePrices';
  for (const name of [products, prices]) {
    if (!COLLECTION.test(name)) throw new TypeError('collection is not a valid collection name');
  }
  const checked = (id: string): string => {
    if (!DOC_ID.test(id)) throw new TypeError('not a product or price id');
    return id;
  };
  /** What the write rule needs of a stored document. */
  const storedOf = (data: Record<string, unknown> | undefined) => {
    if (data === undefined) return undefined;
    const at = data['observedAt'];
    return {
      final: data['deleted'] === true,
      revision: revisionOf(data['revision'], typeof at === 'number' ? at : 0),
    };
  };
  const revisionIn = async (collection: string, id: string): Promise<string> => {
    const ref = db.collection(collection).doc(checked(id));
    return db.runTransaction(
      async (transaction) => storedOf((await transaction.get(ref)).data())?.revision ?? NO_RECORD,
    );
  };
  const applyByRevision = async (
    collection: string,
    id: string,
    state: ProductState | PriceState | Tombstone,
    expected: string,
  ) => {
    const ref = db.collection(collection).doc(checked(id));
    return db.runTransaction(async (transaction) => {
      const stored = storedOf((await transaction.get(ref)).data());
      const result = decideRevision(stored, state.deleted, expected);
      if (result !== 'written') return result === 'final' ? ('stale' as const) : result;
      transaction.set(ref, { ...state, revision: randomUUID() }, { merge: true });
      return result;
    });
  };
  const apply = async (
    collection: string,
    id: string,
    state: ProductState | PriceState | Tombstone,
  ) => {
    const ref = db.collection(collection).doc(checked(id));
    return db.runTransaction(async (transaction) => {
      const current = (await transaction.get(ref)).data();
      if (current !== undefined) {
        const seen = current['observedAt'];
        if (typeof seen === 'number' && seen > state.observedAt) return 'stale' as const;
        if (current['deleted'] === true && !state.deleted) return 'stale' as const;
      }
      transaction.set(ref, { ...state }, { merge: true });
      return 'written' as const;
    });
  };
  const read = async (collection: string, id: string) => {
    const ref = db.collection(collection).doc(checked(id));
    return db.runTransaction(async (transaction) => (await transaction.get(ref)).data());
  };
  return {
    productRevision: (id) => revisionIn(products, id),
    applyProduct: (id, state, expected) =>
      expected === undefined
        ? apply(products, id, state)
        : applyByRevision(products, id, state, expected),
    priceRevision: (id) => revisionIn(prices, id),
    applyPrice: (id, state, expected) =>
      expected === undefined
        ? apply(prices, id, state)
        : applyByRevision(prices, id, state, expected),
    getProduct: (id) => read(products, id),
    getPrice: (id) => read(prices, id),
  };
}
