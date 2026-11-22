import type { UnlinkedDatabase } from '../subscriptions/unlinked-firestore-store.js';

/** One price as a client sees it. */
export interface DisplayPrice {
  readonly id: string;
  /** In the smallest currency unit. */
  readonly amount: number;
  readonly currency: string;
  /** `one_time` or `recurring`. */
  readonly type: string;
  readonly interval: string | null;
  readonly intervalCount: number | null;
}

/** The document a client may read: display fields only, no metadata, no customer data, no timestamps. */
export interface DisplayProduct {
  readonly name: string;
  readonly description: string | null;
  readonly images: readonly string[];
  /** The default price, when it is one of `prices`; else null. */
  readonly defaultPriceId: string | null;
  readonly prices: readonly DisplayPrice[];
}

/** Anything that refreshes the display document of one product. */
export interface DisplayCatalogue {
  /** Rebuilds the display document of a product from the private catalogue. Resolves `written` or `removed`. */
  refresh(productId: string): Promise<'written' | 'removed'>;
}

/**
 * The display document of a product, or null when it has none: the product is missing, inactive or deleted, or it has no price a client can show.
 * A price is shown only when it is active, not deleted, charged per unit with a whole amount, and not metered (a tiered or usage-based price has no
 * single amount). Prices are sorted by currency, then amount, then id, so the same input gives the same document.
 */
export function displayProduct(
  product: Readonly<Record<string, unknown>> | undefined,
  priceRows: readonly { readonly id: string; readonly data: Readonly<Record<string, unknown>> }[],
): DisplayProduct | null {
  if (product === undefined || product['active'] !== true || product['deleted'] === true)
    return null;
  const name = product['name'];
  if (typeof name !== 'string' || name === '') return null;
  const prices: DisplayPrice[] = [];
  for (const { id, data } of priceRows) {
    const amount = data['unitAmount'];
    const currency = data['currency'];
    const type = data['type'];
    if (data['active'] !== true || data['deleted'] === true) continue;
    if (data['billingScheme'] === 'tiered' || data['usageType'] === 'metered') continue;
    if (typeof amount !== 'number' || !Number.isInteger(amount) || amount < 0) continue;
    if (typeof currency !== 'string' || typeof type !== 'string') continue;
    const interval = data['interval'];
    const intervalCount = data['intervalCount'];
    prices.push({
      id,
      amount,
      currency,
      type,
      interval: typeof interval === 'string' ? interval : null,
      intervalCount: typeof intervalCount === 'number' ? intervalCount : null,
    });
  }
  if (prices.length === 0) return null;
  prices.sort(
    (a, b) =>
      a.currency.localeCompare(b.currency) || a.amount - b.amount || a.id.localeCompare(b.id),
  );
  const description = product['description'];
  const images = product['images'];
  const defaultPriceId = product['defaultPriceId'];
  return {
    name,
    description: typeof description === 'string' ? description : null,
    images: Array.isArray(images) ? (images as unknown[]).filter((i) => typeof i === 'string') : [],
    defaultPriceId:
      typeof defaultPriceId === 'string' && prices.some((p) => p.id === defaultPriceId)
        ? defaultPriceId
        : null,
    prices,
  };
}

export interface FirestoreDisplayCatalogueOptions {
  /** The collection a client may read, one document per product. Default `stripeCatalogueDisplay`. */
  readonly collection?: string;
  /** The private products collection. Default `stripeProducts`. */
  readonly productsCollection?: string;
  /** The private prices collection. Default `stripePrices`. */
  readonly pricesCollection?: string;
}

const COLLECTION = /^[A-Za-z][A-Za-z0-9_-]{0,99}$/;
const PRODUCT_ID = /^prod_[A-Za-z0-9_]{1,200}$/;
/** A product with more prices than this shows the first ones in the sort order of its query; a catalogue page does not need more. */
const MAX_PRICES = 100;

/**
 * The opt-in client-readable catalogue on Firestore. `refresh` reads the private product and its prices, then writes the display document or
 * removes it, so an archived or deleted product, or one with no showable price, disappears. It is safe to repeat. The kit never opens the
 * collection to clients: the `firestore.catalogue-display.rules` file does that, and you add it yourself.
 */
export function createFirestoreDisplayCatalogue(
  db: UnlinkedDatabase,
  options: FirestoreDisplayCatalogueOptions = {},
): DisplayCatalogue {
  if (typeof (db as Partial<UnlinkedDatabase> | undefined)?.runTransaction !== 'function') {
    throw new TypeError('db must be a Firestore database');
  }
  const display = options.collection ?? 'stripeCatalogueDisplay';
  const products = options.productsCollection ?? 'stripeProducts';
  const prices = options.pricesCollection ?? 'stripePrices';
  for (const name of [display, products, prices]) {
    if (!COLLECTION.test(name)) throw new TypeError('collection is not a valid collection name');
  }
  if (new Set([display, products, prices]).size !== 3) {
    throw new TypeError('the display collection must differ from the private collections');
  }
  return {
    async refresh(productId) {
      if (!PRODUCT_ID.test(productId)) throw new TypeError('not a product id');
      const product = await db.runTransaction(async (transaction) =>
        (await transaction.get(db.collection(products).doc(productId))).data(),
      );
      const snapshot = await db
        .collection(prices)
        .where('productId', '==', productId)
        .limit(MAX_PRICES)
        .get();
      const document = displayProduct(
        product,
        snapshot.docs.map((doc) => ({ id: doc.id, data: doc.data() })),
      );
      const ref = db.collection(display).doc(productId);
      return db.runTransaction((transaction) => {
        if (document === null) {
          transaction.delete(ref);
          return Promise.resolve('removed' as const);
        }
        transaction.set(ref, { ...document }); // replaces the whole document: no field survives that the projection did not write
        return Promise.resolve('written' as const);
      });
    },
  };
}
