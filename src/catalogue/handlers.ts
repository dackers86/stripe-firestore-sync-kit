import type { EventHandler, WebhookEvent } from '../webhook/handler.js';
import { PRICE_ID, PRODUCT_ID } from './ids.js';
import type { DisplayCatalogue } from './display.js';
import type { CatalogueStore, CatalogueStripeClient } from './types.js';
import { writePrice, writeProduct, type MissingRule } from './write.js';
import { clientMode, withModeOnHandlers } from '../mode.js';

export interface CatalogueHandlersInput {
  readonly stripe: CatalogueStripeClient;
  readonly catalogue: CatalogueStore;
  /** Optional: refreshes the client-readable display document of the product after each product or price event. */
  readonly display?: DisplayCatalogue;
  /** The clock, in milliseconds since the epoch. Tests replace it. */
  readonly now?: () => number;
}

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
 * object Stripe no longer has is written as a tombstone (inactive and deleted) over the fields it had only for a deletion event (`product.deleted`, `price.deleted`). Any other event leaves the stored record as it is when Stripe has nothing for the id, so an object the key cannot see does not mark it deleted. A deleted object is never revived.
 * The write is checked against the record's revision, read before the fetch: when the record changed meanwhile, the handler fetches again, up to
 * five times, and then the delivery fails and is sent again. With a display catalogue, a price event also fetches the price's product again before the display document is rebuilt, so a product archived without an event does not come back to the display. An object of another mode and an object that is not the one the event named are skipped with a code and nothing is written.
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
  if (
    typeof store?.applyProduct !== 'function' ||
    typeof store.applyPrice !== 'function' ||
    typeof store.productRevision !== 'function' ||
    typeof store.priceRevision !== 'function'
  ) {
    throw new TypeError(
      'catalogue must provide applyProduct, applyPrice, productRevision and priceRevision',
    );
  }
  const now = input.now ?? Date.now;
  const mode = clientMode(input.stripe);
  const metadataKeys = input.display?.publicMetadataKeys;
  const deps = { stripe: input.stripe, catalogue: input.catalogue, mode, now, metadataKeys };

  // Only a deletion event may tombstone a missing object; any other event leaves the stored record alone when Stripe has nothing for the id.
  const onProduct =
    (missing: MissingRule): EventHandler =>
    async (event) => {
      const id = objectId(event);
      if (typeof id !== 'string' || !PRODUCT_ID.test(id)) return { skipped: 'no_object_id' };
      const skipped = await writeProduct(deps, id, missing);
      if (skipped !== undefined) return skipped;
      await input.display?.refresh(id);
      return undefined;
    };

  const onPrice =
    (missing: MissingRule): EventHandler =>
    async (event) => {
      const id = objectId(event);
      if (typeof id !== 'string') return { skipped: 'no_object_id' };
      if (!PRICE_ID.test(id)) return { skipped: 'unsupported_id' };
      const skipped = await writePrice(deps, id, missing);
      if (skipped !== undefined) return skipped;
      if (input.display !== undefined) {
        const productId = (await input.catalogue.getPrice(id))?.['productId']; // a deleted price keeps the product it had
        if (typeof productId === 'string' && PRODUCT_ID.test(productId)) {
          // The product is read again first: if its archive event never arrived, the stored product would still be active and the display document would come back.
          await writeProduct(deps, productId);
          await input.display.refresh(productId);
        }
      }
      return undefined;
    };

  return withModeOnHandlers(mode, {
    'product.created': onProduct('skip'),
    'product.updated': onProduct('skip'),
    'product.deleted': onProduct('tombstone'),
    'price.created': onPrice('skip'),
    'price.updated': onPrice('skip'),
    'price.deleted': onPrice('tombstone'),
  });
}
