import type { DisplayCatalogue } from './display.js';
import { PRICE_ID, PRODUCT_ID } from './ids.js';
import type { CatalogueListApi, CatalogueStore, CatalogueStripeClient } from './types.js';
import { writePrice, writeProduct, type CatalogueWriteResult } from './write.js';
import { clientMode, isModeObject } from '../mode.js';

export interface CatalogueSyncOptions {
  /** The list calls find the items; each one is then fetched and written by its id, as the event handlers do. */
  readonly stripe: CatalogueListApi & CatalogueStripeClient;
  readonly catalogue: CatalogueStore;
  /** Items per request, 1 to 100 (default 100: Stripe's largest page). */
  readonly pageSize?: number;
  /**
   * The most products, and the most prices, one run reads (default 1000), counting an item of another mode that it reads but does not write. The run
   * stops at exactly that many, in the middle of a page if need be, and requests no further page. There is no cursor between runs: a later run starts again from the first page
   * and does not get past the limit. To sync a larger catalogue, set this above the number of active products and above the number of active prices.
   */
  readonly maxItems?: number;
  /** Optional: after the sync, refreshes the display document of every product it wrote, or that a price it wrote belongs to. */
  readonly display?: DisplayCatalogue;
  /**
   * Opt in (default false). After the listing, every stored product and price that is still active in the catalogue but was not in the active listing is fetched by its id
   * and written as Stripe says now; an item Stripe returns nothing for is left as stored. That repairs an archive or delete whose event the kit never got. It reads the stored ids with
   * `listActive` of the store (the Firestore store has it; a store without it is refused), up to `maxItems` of each, and it is skipped when the run stopped at `maxItems`,
   * because the listing is then incomplete. Cost: one Stripe fetch for each such item.
   */
  readonly reconcile?: boolean;
  /** The clock, in milliseconds since the epoch. Tests replace it. */
  readonly now?: () => number;
}

export interface CatalogueSyncResult {
  /** Active products read and handled. */
  readonly products: number;
  /** Active prices read and handled. */
  readonly prices: number;
  /** Items left out: not in the mode of the client, or an id the catalogue does not keep (see `ids.ts`), or one Stripe answered with nothing for. */
  readonly refused: number;
  /**
   * Active items Stripe listed whose stored record is a deletion. A deleted record is never written again, so these are left deleted and are
   * not counted in `products` or `prices`. Each one is a product or price that a deletion event, or an earlier sync, marked deleted; if Stripe has
   * it active, it cannot be brought back by this kit.
   */
  readonly deletedRecords: number;
  /** `complete` when every active product and price was read, `max_items` when `maxItems` left at least one item unread. */
  readonly stopped: 'complete' | 'max_items';
  /**
   * With `reconcile`: what the check of the stored active items found. `products` and `prices` count the items the active listing did not return
   * that Stripe still has, fetched by id and written as Stripe says now. `gone` counts the stored active items that Stripe has no longer (a delete
   * whose event was missed): they are left as stored, still active in the catalogue, and need a look. `complete` is false when a stored list was
   * cut at `maxItems`, or the run stopped at `maxItems` so the check did not run: the check then did not see every stored active item. Absent without `reconcile`.
   */
  readonly reconciled?: {
    readonly products: number;
    readonly prices: number;
    readonly gone: { readonly products: number; readonly prices: number };
    /** The ids of the `gone` items, the same as their counts, at most `maxItems` of each: a stored item Stripe has no longer, to look at. */
    readonly goneIds: { readonly products: string[]; readonly prices: string[] };
    readonly complete: boolean;
  };
}

/**
 * A one-off sync of the active products and prices from Stripe into the catalogue, a page at a time (Stripe's `active` filter, a limit of up
 * to 100 and the id of the last item as the cursor). The list only finds the items: each one is then read, fetched from Stripe and written
 * by its id exactly as an event handler does it, checked against the revision of the stored record, so a state that an event wrote in the
 * meantime is never replaced by an older one, and running the sync again writes the same documents. It lists only active
 * items: an item that was archived or deleted while no event reached the kit is not changed here; recover those with the backfill of missed
 * events. With a `display`, the product of each price it wrote is read again before its display document is rebuilt, so an archived product gets no document from its active prices. An item that is not in the mode of the client is never written; it is counted as refused. An item whose stored record is a deletion is not written either, and is counted in `deletedRecords`: a deleted record is never written again. A failure in a list or a write throws; what was already written stays, and a later run writes the rest, up to `maxItems`.
 */
export async function syncCatalogue(options: CatalogueSyncOptions): Promise<CatalogueSyncResult> {
  const stripe = options.stripe as
    | {
        products?: { list?: unknown; retrieve?: unknown };
        prices?: { list?: unknown; retrieve?: unknown };
      }
    | undefined;
  if (
    typeof stripe?.products?.list !== 'function' ||
    typeof stripe.prices?.list !== 'function' ||
    typeof stripe.products.retrieve !== 'function' ||
    typeof stripe.prices.retrieve !== 'function'
  ) {
    throw new TypeError(
      'stripe must provide products.list, prices.list, products.retrieve and prices.retrieve',
    );
  }
  const catalogue = options.catalogue as Partial<CatalogueStore> | undefined;
  if (
    typeof catalogue?.applyProduct !== 'function' ||
    typeof catalogue.applyPrice !== 'function' ||
    typeof catalogue.productRevision !== 'function' ||
    typeof catalogue.priceRevision !== 'function'
  ) {
    throw new TypeError(
      'catalogue must provide applyProduct, applyPrice, productRevision and priceRevision',
    );
  }
  if (options.reconcile === true && typeof catalogue.listActive !== 'function')
    throw new TypeError('catalogue must provide listActive to reconcile');
  const pageSize = options.pageSize ?? 100;
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new RangeError('pageSize must be a whole number from 1 to 100');
  }
  const maxItems = options.maxItems ?? 1000;
  if (!Number.isInteger(maxItems) || maxItems < 1)
    throw new RangeError('maxItems must be a whole number of at least 1');
  const now = options.now ?? Date.now;
  const mode = clientMode(options.stripe);

  const metadataKeys = options.display?.publicMetadataKeys;
  const deps = { stripe: options.stripe, catalogue: options.catalogue, mode, now, metadataKeys };
  const touched = new Set<string>();
  const listedProducts = new Set<string>();
  const listedPrices = new Set<string>();
  const productsWritten = new Set<string>();
  let refused = 0;
  let deletedRecords = 0;
  let stopped: CatalogueSyncResult['stopped'] = 'complete';

  /** Read through a function: the walks set `stopped` in their own closure, which the compiler does not follow. */
  const stoppedAtMax = (): boolean => stopped === 'max_items';

  async function walk<T extends { readonly id: string; readonly livemode: boolean }>(
    list: (params: {
      active: true;
      limit: number;
      starting_after?: string;
    }) => Promise<{ data: readonly T[]; has_more: boolean }>,
    idRule: RegExp,
    write: (item: T) => Promise<CatalogueWriteResult>,
  ): Promise<number> {
    let handled = 0;
    let seen = 0;
    let cursor: string | undefined;
    for (;;) {
      const page = await list({
        active: true,
        limit: pageSize,
        ...(cursor === undefined ? {} : { starting_after: cursor }),
      });
      for (const item of page.data) {
        if (seen >= maxItems) {
          stopped = 'max_items'; // an item exists beyond the cap: it is left unread
          return handled;
        }
        seen += 1;
        if (!isModeObject(item.livemode, mode) || !idRule.test(item.id)) {
          refused += 1;
          continue;
        }
        const skipped = await write(item);
        if (skipped !== undefined) {
          // the fetch showed another mode or another object, or nothing; or the stored record is a deletion that stays
          if (skipped.skipped === 'deleted_record') deletedRecords += 1;
          else refused += 1;
          continue;
        }
        handled += 1;
      }
      const last = page.data.at(-1);
      if (!page.has_more || last === undefined) return handled;
      if (seen >= maxItems) {
        stopped = 'max_items'; // the cap fell on the end of a page and more pages exist: no further page is requested
        return handled;
      }
      cursor = last.id;
    }
  }

  const products = await walk(
    (params) => options.stripe.products.list(params),
    PRODUCT_ID,
    async (item) => {
      listedProducts.add(item.id);
      const skipped = await writeProduct(deps, item.id);
      if (skipped === undefined) {
        touched.add(item.id);
        productsWritten.add(item.id);
      }
      return skipped;
    },
  );
  const prices = await walk(
    (params) => options.stripe.prices.list(params),
    PRICE_ID,
    async (item) => {
      listedPrices.add(item.id);
      const skipped = await writePrice(deps, item.id);
      if (skipped === undefined) touched.add(item.product);
      return skipped;
    },
  );
  const reconciled = {
    products: 0,
    prices: 0,
    gone: { products: 0, prices: 0 },
    goneIds: { products: [] as string[], prices: [] as string[] },
    complete: true,
  };
  if (options.reconcile === true) {
    if (stoppedAtMax()) reconciled.complete = false;
    else {
      const stored = await (catalogue as Required<Pick<CatalogueStore, 'listActive'>>).listActive(
        maxItems,
      );
      // as many ids as the limit: the store may hold more active items than it returned
      if (stored.products.length >= maxItems || stored.prices.length >= maxItems)
        reconciled.complete = false;
      for (const id of stored.products) {
        if (listedProducts.has(id) || !PRODUCT_ID.test(id)) continue;
        const skipped = await writeProduct(deps, id);
        if (skipped === undefined) {
          reconciled.products += 1;
          touched.add(id);
          productsWritten.add(id);
        } else if (skipped.skipped === 'not_found') {
          reconciled.gone.products += 1;
          reconciled.goneIds.products.push(id);
        } else refused += 1;
      }
      for (const id of stored.prices) {
        if (listedPrices.has(id) || !PRICE_ID.test(id)) continue;
        const skipped = await writePrice(deps, id);
        if (skipped === undefined) {
          reconciled.prices += 1;
          // the product of a price that is no longer listed is rebuilt too: read its record, which holds the product id
          const productId = (await options.catalogue.getPrice(id))?.['productId'];
          if (typeof productId === 'string') touched.add(productId);
        } else if (skipped.skipped === 'not_found') {
          reconciled.gone.prices += 1;
          reconciled.goneIds.prices.push(id);
        } else refused += 1;
      }
    }
  }
  for (const productId of touched) {
    if (!PRODUCT_ID.test(productId) || options.display === undefined) continue;
    // A product that only a price named is read now: one archived without an event must not get its display document from its active prices.
    if (!productsWritten.has(productId)) await writeProduct(deps, productId);
    await options.display.refresh(productId);
  }
  return {
    products,
    prices,
    refused,
    deletedRecords,
    stopped,
    ...(options.reconcile === true ? { reconciled } : {}),
  };
}
