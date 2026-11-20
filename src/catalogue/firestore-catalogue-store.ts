import type { PaymentDatabase } from '../payments/firestore-payment-store.js';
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
 * A catalogue store on Firestore: one document per product and one per price. One transaction reads the document and writes the new state
 * only when it is not older (by the time the kit started fetching it) and the document is not marked deleted. A product or price that Stripe
 * no longer has is written as a tombstone (inactive and deleted) over the fields it had, and never comes back. Writes merge, so fields other code
 * adds are kept. The database has the same small shape as the one the payment store uses.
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
    applyProduct: (id, state) => apply(products, id, state),
    applyPrice: (id, state) => apply(prices, id, state),
    getProduct: (id) => read(products, id),
    getPrice: (id) => read(prices, id),
  };
}
