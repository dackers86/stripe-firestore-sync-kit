import type { UnlinkedDatabase } from '../subscriptions/unlinked-firestore-store.js';
import { PRICE_ID, PRODUCT_ID } from './ids.js';
import { listedMetadata } from './mapping.js';

/** A Firestore database that can also list one collection in document id order, as `orderBy('__name__')` does. */
export interface DisplayDatabase extends UnlinkedDatabase {
  collection(path: string): Omit<ReturnType<UnlinkedDatabase['collection']>, 'where'> & {
    where(field: string, op: '==', value: string): DisplayQuery;
    orderBy(field: '__name__'): DisplayOrdered;
  };
}
interface DisplayQuery {
  where(field: string, op: '==', value: boolean): DisplayQuery;
  limit(count: number): {
    get(): Promise<{
      readonly docs: readonly {
        readonly id: string;
        data(): Readonly<Record<string, unknown>>;
      }[];
    }>;
  };
}
interface DisplayOrdered {
  startAfter(id: string): DisplayOrdered;
  limit(count: number): { get(): Promise<{ readonly docs: readonly { readonly id: string }[] }> };
}

/** One price as a client sees it. */
export interface DisplayPrice {
  readonly id: string;
  /** In the smallest currency unit. */
  readonly amount: number;
  readonly currency: string;
  /** Whether `amount` includes tax; null when not known. `unspecified` is a price whose tax behaviour was never set. */
  readonly taxBehavior: 'inclusive' | 'exclusive' | 'unspecified' | null;
  /** `one_time` or `recurring`. */
  readonly type: string;
  readonly interval: string | null;
  readonly intervalCount: number | null;
}

/** The document a client may read: display fields only, no customer data, no timestamps, and no metadata except the listed keys. */
export interface DisplayProduct {
  readonly name: string;
  readonly description: string | null;
  readonly images: readonly string[];
  /** The default price, when it is one of `prices`; else null. */
  readonly defaultPriceId: string | null;
  readonly prices: readonly DisplayPrice[];
  /** The product metadata of the keys in `publicMetadataKeys`, public to whoever can read the document. Missing when there is none. */
  readonly metadata?: Readonly<Record<string, string>>;
}

/** Anything that refreshes the display document of one product. */
export interface DisplayCatalogue {
  /** The product metadata keys to publish. The handlers and the sync keep these, and no other, in the private product record. */
  readonly publicMetadataKeys?: readonly string[];
  /** Rebuilds the display document of a product from the private catalogue. Resolves `written` or `removed`. */
  refresh(productId: string): Promise<'written' | 'removed'>;
}

/** What a bounded refresh of the whole display collection needs from the store. */
export interface DisplayStore {
  /** The product metadata keys to publish; the bounded refresh uses them. */
  readonly publicMetadataKeys?: readonly string[];
  /** The ids of up to `limit` display documents (1 to 500) in id order, after the id `after` when given. Reads only the display collection. */
  listIds(after: string | undefined, limit: number): Promise<string[]>;
  /**
   * Makes the display document of a product equal `document`, or removes it when `document` is null. Resolves `unchanged`, with no write, when the
   * stored document already equals it. Reads and writes only the display collection.
   */
  replace(
    productId: string,
    document: DisplayProduct | null,
  ): Promise<'written' | 'removed' | 'unchanged'>;
}

type Tx = Parameters<Parameters<UnlinkedDatabase['runTransaction']>[0]>[0];
type Ref = Parameters<Tx['set']>[0];

/** Removes the display document when there is none to show, else replaces the whole document: no field survives that the projection did not write. */
function put(transaction: Tx, ref: Ref, document: DisplayProduct | null): 'written' | 'removed' {
  if (document === null) {
    transaction.delete(ref);
    return 'removed';
  }
  transaction.set(ref, { ...document });
  return 'written';
}

/** Whether two plain JSON values are equal, whatever the order of the keys in an object. */
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => Object.hasOwn(right, key) && sameJson(left[key], right[key]))
  );
}

/**
 * The display document of a product, or null when it has none: the product is missing, inactive or deleted, or it has no price a client can show.
 * A price is shown only when it is active, not deleted, charged per unit with a whole amount, not metered, and not divided into groups of units (a tiered, usage-based or per-group price has no
 * single amount). Prices are sorted by currency, then amount, then id, so the same input gives the same document.
 */
export function displayProduct(
  product: Readonly<Record<string, unknown>> | undefined,
  priceRows: readonly { readonly id: string; readonly data: Readonly<Record<string, unknown>> }[],
  publicMetadataKeys: readonly string[] = [],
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
    if (!PRICE_ID.test(id)) continue; // an old plan an earlier sync wrote cannot be sold
    if (data['billingScheme'] === 'tiered' || data['usageType'] === 'metered') continue;
    // 10 per group of 5 is not 10 each: a price that divides the quantity has no single amount to show
    if (data['transformQuantity'] != null) continue;
    if (typeof amount !== 'number' || !Number.isInteger(amount) || amount < 0) continue;
    if (typeof currency !== 'string' || typeof type !== 'string') continue;
    const tax = data['taxBehavior'];
    const interval = data['interval'];
    const intervalCount = data['intervalCount'];
    prices.push({
      id,
      amount,
      currency,
      taxBehavior: tax === 'inclusive' || tax === 'exclusive' || tax === 'unspecified' ? tax : null,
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
  const metadata = listedMetadata(product['metadata'], publicMetadataKeys);
  return {
    name,
    description: typeof description === 'string' ? description : null,
    images: Array.isArray(images) ? (images as unknown[]).filter((i) => typeof i === 'string') : [],
    defaultPriceId:
      typeof defaultPriceId === 'string' && prices.some((p) => p.id === defaultPriceId)
        ? defaultPriceId
        : null,
    prices,
    ...(metadata === null ? {} : { metadata }),
  };
}

export interface FirestoreDisplayCatalogueOptions {
  /** The collection a client may read, one document per product. Default `stripeCatalogueDisplay`. */
  readonly collection?: string;
  /** The private products collection. Default `stripeProducts`. */
  readonly productsCollection?: string;
  /** The private prices collection. Default `stripePrices`. */
  readonly pricesCollection?: string;
  /**
   * The product metadata keys copied into the display document, at most 50. Empty by default: no metadata is published. **Every value of a
   * listed key becomes public** to anyone who can read the display collection, so list only keys made to be shown, and pass the same display
   * catalogue to the handlers and the sync.
   */
  readonly publicMetadataKeys?: readonly string[];
}

/** A Stripe metadata key is up to 40 characters with no square brackets; Firestore reserves field names like `__name__`. */
const isMetadataKey = (key: unknown): boolean =>
  typeof key === 'string' &&
  /^[^[\]]{1,40}$/.test(key) &&
  !(key.startsWith('__') && key.endsWith('__'));

const COLLECTION = /^[A-Za-z][A-Za-z0-9_-]{0,99}$/;
/** A product with more active prices than this shows the first ones in the sort order of its query; a catalogue page does not need more. */
const MAX_PRICES = 100;

/**
 * The opt-in client-readable catalogue on Firestore. `refresh` reads the private product and its prices, then writes the display document or
 * removes it, so an archived or deleted product, or one with no showable price, disappears. It is safe to repeat. The kit never opens the
 * collection to clients: the `firestore.catalogue-display.rules` file does that, and you add it yourself.
 */
export function createFirestoreDisplayCatalogue(
  db: DisplayDatabase,
  options: FirestoreDisplayCatalogueOptions = {},
): DisplayCatalogue & DisplayStore {
  if (typeof (db as Partial<DisplayDatabase> | undefined)?.runTransaction !== 'function') {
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
  const listed: unknown = options.publicMetadataKeys ?? [];
  if (!Array.isArray(listed) || listed.length > 50 || !listed.every(isMetadataKey)) {
    throw new TypeError('publicMetadataKeys must be up to 50 Stripe metadata keys');
  }
  const publicMetadataKeys = Object.freeze([...new Set(listed as string[])]);
  return {
    publicMetadataKeys,
    async refresh(productId) {
      if (!PRODUCT_ID.test(productId)) throw new TypeError('not a product id');
      const product = await db.runTransaction(async (transaction) =>
        (await transaction.get(db.collection(products).doc(productId))).data(),
      );
      const snapshot = await db
        .collection(prices)
        .where('productId', '==', productId)
        .where('active', '==', true)
        .limit(MAX_PRICES)
        .get();
      const document = displayProduct(
        product,
        snapshot.docs.map((doc) => ({ id: doc.id, data: doc.data() })),
        publicMetadataKeys,
      );
      const ref = db.collection(display).doc(productId);
      return db.runTransaction((transaction) => Promise.resolve(put(transaction, ref, document)));
    },
    async listIds(after, limit) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
        throw new TypeError('limit must be a whole number from 1 to 500');
      }
      if (after !== undefined && !PRODUCT_ID.test(after)) throw new TypeError('not a product id');
      const ordered = db.collection(display).orderBy('__name__');
      const snapshot = await (after === undefined ? ordered : ordered.startAfter(after))
        .limit(limit)
        .get();
      return snapshot.docs.map((doc) => doc.id);
    },
    async replace(productId, document) {
      if (!PRODUCT_ID.test(productId)) throw new TypeError('not a product id');
      const ref = db.collection(display).doc(productId);
      return db.runTransaction(async (transaction) => {
        const stored = (await transaction.get(ref)).data();
        if (document === null ? stored === undefined : sameJson(stored, document)) {
          return 'unchanged' as const;
        }
        return put(transaction, ref, document);
      });
    },
  };
}
