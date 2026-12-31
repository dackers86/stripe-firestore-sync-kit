import { clientMode, isModeObject } from '../mode.js';
import { displayProduct, type DisplayStore } from './display.js';
import { priceState, productState } from './mapping.js';
import type { ListPage, PriceObject, ProductObject } from './types.js';
import { PRODUCT_ID } from './ids.js';

/** The two Stripe calls a display refresh makes for each product it checks. */
export interface DisplayRefreshStripe {
  readonly products: { retrieve(id: string): Promise<ProductObject | null> };
  readonly prices: {
    list(params: {
      readonly product: string;
      readonly active: true;
      readonly limit: number;
    }): Promise<ListPage<PriceObject>>;
  };
}

export interface RefreshDisplayCatalogueInput {
  readonly stripe: DisplayRefreshStripe;
  readonly display: DisplayStore;
  /** How many display documents to check in this call, 1 to 100. Default 25. Each costs two Stripe calls. */
  readonly maxProducts?: number;
  /** The `nextCursor` of the previous call; leave out to start at the beginning. */
  readonly after?: string | undefined;
  /** The clock, in milliseconds. Default `Date.now`. */
  readonly now?: () => number;
}

export interface RefreshDisplayCatalogueResult {
  /** The display documents looked at in this call. */
  readonly checked: number;
  readonly written: number;
  readonly removed: number;
  readonly unchanged: number;
  /** Products Stripe or the database failed on; their documents are left as they were, to be checked on a later pass. */
  readonly failed: number;
  /** Products and prices left out because their `livemode` is not the mode of the client. A product left out keeps its document as it is. */
  readonly skipped: number;
  /** Ids of products Stripe does not know: deleted, or never in this account or mode. Stripe answers both the same way, so their documents stay. */
  readonly gone: readonly string[];
  /** Pass this as `after` to continue; undefined when the end of the collection was reached. */
  readonly nextCursor: string | undefined;
}

const MAX_PRICES = 100;

/**
 * Checks a bounded batch of the display documents against Stripe and fixes the ones that drifted: a product that is archived loses its
 * document, a changed name or price is rewritten, and one that is already right is not written at all. It reads and writes only the display
 * collection, and it makes at most `2 * maxProducts` Stripe calls. It never adds a product that has no document: the catalogue handlers and the
 * one-off sync do that. A failure on one product is counted, not thrown, and the rest of the batch goes on.
 *
 * Only objects of the client's mode (`stripe.mode`, test when the client names none) are used. A product Stripe does not know keeps its document
 * and its id is returned in `gone`, because a key of another account gets the same answer as a deleted product.
 */
export async function refreshDisplayCatalogue(
  input: RefreshDisplayCatalogueInput,
): Promise<RefreshDisplayCatalogueResult> {
  const { stripe, display, after } = input;
  const maxProducts = input.maxProducts ?? 25;
  const client = stripe as Partial<DisplayRefreshStripe> | undefined;
  if (
    typeof client?.products?.retrieve !== 'function' ||
    typeof client.prices?.list !== 'function'
  ) {
    throw new TypeError('stripe must have products.retrieve and prices.list');
  }
  if (typeof (display as Partial<DisplayStore> | undefined)?.listIds !== 'function') {
    throw new TypeError('display must be a display catalogue');
  }
  if (!Number.isInteger(maxProducts) || maxProducts < 1 || maxProducts > 100) {
    throw new TypeError('maxProducts must be a whole number from 1 to 100');
  }
  if (after !== undefined && !PRODUCT_ID.test(after))
    throw new TypeError('after is not a product id');
  const now = input.now ?? Date.now;
  const mode = clientMode(stripe);
  const ids = await display.listIds(after, maxProducts);
  let written = 0;
  let removed = 0;
  let unchanged = 0;
  let failed = 0;
  let skipped = 0;
  const gone: string[] = [];
  for (const id of ids) {
    try {
      const observedAt = now();
      const live = await stripe.products.retrieve(id);
      if (live === null) {
        gone.push(id);
        continue;
      }
      if (!isModeObject(live.livemode, mode)) {
        skipped += 1;
        continue;
      }
      let document = null;
      if (live.active) {
        const page = await stripe.prices.list({ product: id, active: true, limit: MAX_PRICES });
        const own = page.data.filter((p) => isModeObject(p.livemode, mode));
        const refused = page.data.length - own.length;
        skipped += refused;
        document = displayProduct(
          { ...productState(live, observedAt, display.publicMetadataKeys) },
          own.map((p) => ({ id: p.id, data: { ...priceState(p, observedAt) } })),
          display.publicMetadataKeys,
        );
        if (document === null && refused > 0) continue; // never remove on an answer of another mode
      }
      const outcome = await display.replace(id, document);
      if (outcome === 'written') written += 1;
      else if (outcome === 'removed') removed += 1;
      else unchanged += 1;
    } catch {
      failed += 1;
    }
  }
  return {
    checked: ids.length,
    written,
    removed,
    unchanged,
    failed,
    skipped,
    gone,
    nextCursor: ids.length === maxProducts ? ids[ids.length - 1] : undefined,
  };
}
