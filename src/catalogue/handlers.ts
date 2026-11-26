import type { EventHandler, WebhookEvent } from '../webhook/handler.js';
import type { DisplayCatalogue } from './display.js';
import { priceState, productState } from './mapping.js';
import type { CatalogueStore, CatalogueStripeClient, Tombstone } from './types.js';
import { clientMode, modeRefusal, withModeOnHandlers } from '../mode.js';

export interface CatalogueHandlersInput {
  readonly stripe: CatalogueStripeClient;
  readonly catalogue: CatalogueStore;
  /** Optional: refreshes the client-readable display document of the product after each product or price event. */
  readonly display?: DisplayCatalogue;
  /** The clock, in milliseconds since the epoch. Tests replace it. */
  readonly now?: () => number;
}

const PRODUCT_ID = /^prod_[A-Za-z0-9_]{1,200}$/;
const PRICE_ID = /^price_[A-Za-z0-9_]{1,200}$/;

function objectId(event: WebhookEvent): unknown {
  const data = event.data;
  if (typeof data !== 'object' || data === null) return undefined;
  const object = (data as { object?: unknown }).object;
  return typeof object === 'object' && object !== null
    ? (object as { id?: unknown }).id
    : undefined;
}

/**
 * The handlers for the product and price catalogue, to be passed as `handlers` to the webhook handler: `product.created`, `product.updated`,
 * `product.deleted`, `price.created`, `price.updated` and `price.deleted`. They are off unless they are created and passed in.
 *
 * An event only says which product or price changed. The handler fetches the object from Stripe again and writes what Stripe says now, never what
 * the event body says, so a stale or replayed body cannot set a name, an amount or an active flag. An archived object is written as inactive. An
 * object Stripe no longer has is written as a tombstone (inactive and deleted) over the fields it had, and a deleted object is never revived. A
 * object of another mode and an object that is not the one the event named are skipped with a code and nothing is written.
 */
export function createCatalogueHandlers(
  input: CatalogueHandlersInput,
): Record<string, EventHandler> {
  const client = input.stripe as
    { products?: { retrieve?: unknown }; prices?: { retrieve?: unknown } } | undefined;
  if (
    typeof client?.products?.retrieve !== 'function' ||
    typeof client.prices?.retrieve !== 'function'
  ) {
    throw new TypeError('stripe must provide products.retrieve and prices.retrieve');
  }
  const store = input.catalogue as Partial<CatalogueStore> | undefined;
  if (typeof store?.applyProduct !== 'function' || typeof store.applyPrice !== 'function') {
    throw new TypeError('catalogue must provide applyProduct and applyPrice');
  }
  const now = input.now ?? Date.now;
  const mode = clientMode(input.stripe);
  const gone = (observedAt: number): Tombstone => ({ active: false, deleted: true, observedAt });

  const onProduct: EventHandler = async (event) => {
    const id = objectId(event);
    if (typeof id !== 'string' || !PRODUCT_ID.test(id)) return { skipped: 'no_object_id' };
    const observedAt = now(); // taken before the fetch: a later fetch always carries a later time
    const product = await input.stripe.products.retrieve(id);
    if (product === null) await input.catalogue.applyProduct(id, gone(observedAt));
    else {
      const refused = modeRefusal(product.livemode, mode);
      if (refused !== undefined) return { skipped: refused };
      if (product.id !== id) return { skipped: 'object_mismatch' };
      await input.catalogue.applyProduct(id, productState(product, observedAt));
    }
    await input.display?.refresh(id);
    return undefined;
  };

  const onPrice: EventHandler = async (event) => {
    const id = objectId(event);
    if (typeof id !== 'string' || !PRICE_ID.test(id)) return { skipped: 'no_object_id' };
    const observedAt = now();
    const price = await input.stripe.prices.retrieve(id);
    if (price === null) await input.catalogue.applyPrice(id, gone(observedAt));
    else {
      const refused = modeRefusal(price.livemode, mode);
      if (refused !== undefined) return { skipped: refused };
      if (price.id !== id) return { skipped: 'object_mismatch' };
      await input.catalogue.applyPrice(id, priceState(price, observedAt));
    }
    if (input.display !== undefined) {
      const productId = (await input.catalogue.getPrice(id))?.['productId']; // a deleted price keeps the product it had
      if (typeof productId === 'string' && PRODUCT_ID.test(productId))
        await input.display.refresh(productId);
    }
    return undefined;
  };

  return withModeOnHandlers(mode, {
    'product.created': onProduct,
    'product.updated': onProduct,
    'product.deleted': onProduct,
    'price.created': onPrice,
    'price.updated': onPrice,
    'price.deleted': onPrice,
  });
}
