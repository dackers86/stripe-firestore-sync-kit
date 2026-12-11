import { retryOnConflict } from '../retry-on-conflict.js';
import { modeRefusal } from '../mode.js';
import type { StripeKeyMode } from '../api-key.js';
import { priceState, productState } from './mapping.js';
import type { CatalogueStore, CatalogueStripeClient, Tombstone } from './types.js';

export interface CatalogueWriteDeps {
  readonly stripe: CatalogueStripeClient;
  readonly catalogue: CatalogueStore;
  readonly mode: StripeKeyMode;
  readonly now: () => number;
}

/** What one write did: nothing to report, or the reason it left the record alone. */
export type CatalogueWriteResult = { readonly skipped: string } | undefined;

const gone = (observedAt: number): Tombstone => ({ active: false, deleted: true, observedAt });

/**
 * Reads the stored revision, fetches the product from Stripe and writes what Stripe says only if the revision is unchanged; when the product
 * changed in between, the whole step starts again with a new fetch, up to the limit of `retryOnConflict`. An absent product is written as a tombstone.
 */
export function writeProduct(deps: CatalogueWriteDeps, id: string): Promise<CatalogueWriteResult> {
  return retryOnConflict(async () => {
    const expected = await deps.catalogue.productRevision(id);
    const observedAt = deps.now(); // taken before the fetch, after the revision was read
    const product = await deps.stripe.products.retrieve(id);
    if (product === null) return deps.catalogue.applyProduct(id, gone(observedAt), expected);
    const refused = modeRefusal(product.livemode, deps.mode);
    if (refused !== undefined) return { skipped: refused };
    if (product.id !== id) return { skipped: 'object_mismatch' };
    return deps.catalogue.applyProduct(id, productState(product, observedAt), expected);
  }).then((answer) => (typeof answer === 'object' ? answer : undefined));
}

/** The same for a price. */
export function writePrice(deps: CatalogueWriteDeps, id: string): Promise<CatalogueWriteResult> {
  return retryOnConflict(async () => {
    const expected = await deps.catalogue.priceRevision(id);
    const observedAt = deps.now();
    const price = await deps.stripe.prices.retrieve(id);
    if (price === null) return deps.catalogue.applyPrice(id, gone(observedAt), expected);
    const refused = modeRefusal(price.livemode, deps.mode);
    if (refused !== undefined) return { skipped: refused };
    if (price.id !== id) return { skipped: 'object_mismatch' };
    return deps.catalogue.applyPrice(id, priceState(price, observedAt), expected);
  }).then((answer) => (typeof answer === 'object' ? answer : undefined));
}
