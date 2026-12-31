import { randomUUID } from 'node:crypto';
import type { PaymentDatabase } from '../payments/firestore-payment-store.js';
import { NO_RECORD, decideRevision, revisionOf } from '../revision.js';
import { PRODUCT_ID } from './ids.js';
import type { CatalogueStore, PriceState, ProductState, Tombstone } from './types.js';

export interface FirestoreCatalogueStoreOptions {
  /** The collection with one document per product. Default `stripeProducts`. */
  readonly productsCollection?: string;
  /** The collection with one document per price. Default `stripePrices`. */
  readonly pricesCollection?: string;
}

/** The one query `listActive` runs: an equality filter on `active` and a limit. Firestore needs only its automatic single-field index for it. */
interface ActiveQuery {
  where(
    field: string,
    op: '==',
    value: boolean,
  ): {
    limit(count: number): {
      get(): Promise<{
        readonly docs: readonly { readonly id: string; data(): Record<string, unknown> }[];
      }>;
    };
  };
}

const COLLECTION = /^[A-Za-z][A-Za-z0-9_-]{0,99}$/;

/**
 * A catalogue store on Firestore: one document per product and one per price. A product is written in one transaction that checks the document
 * still has the revision read before the fetch (`revision`, a random mark that every write changes), so no clock is compared; a document written
 * by an earlier version, with no mark, has the revision of its fetch time. A product that a deletion event names and Stripe no longer has is written as a tombstone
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
    if (!PRODUCT_ID.test(id)) throw new TypeError('not a product or price id');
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
      // a merge keeps the entries of a map that the new state no longer has: those maps are cleared first
      for (const map of ['currencyOptions', 'metadata'] as const) {
        if (map in state) transaction.set(ref, { [map]: null }, { merge: true });
      }
      transaction.set(ref, { ...state, revision: randomUUID() }, { merge: true });
      return result;
    });
  };
  const read = async (collection: string, id: string) => {
    const ref = db.collection(collection).doc(checked(id));
    return db.runTransaction(async (transaction) => (await transaction.get(ref)).data());
  };
  /** The ids of the documents of a collection that are active and not deleted, at most `limit`. */
  const activeIn = async (collection: string, limit: number): Promise<string[]> => {
    const query = db.collection(collection) as unknown as Partial<ActiveQuery>;
    if (typeof query.where !== 'function') throw new TypeError('db cannot query a collection');
    const page = await query.where('active', '==', true).limit(limit).get();
    return page.docs.filter((doc) => doc.data()['deleted'] !== true).map((doc) => doc.id);
  };
  return {
    productRevision: (id) => revisionIn(products, id),
    applyProduct: (id, state, expected) => applyByRevision(products, id, state, expected),
    priceRevision: (id) => revisionIn(prices, id),
    applyPrice: (id, state, expected) => applyByRevision(prices, id, state, expected),
    getProduct: (id) => read(products, id),
    getPrice: (id) => read(prices, id),
    listActive: async (limit) => ({
      products: await activeIn(products, limit),
      prices: await activeIn(prices, limit),
    }),
  };
}
