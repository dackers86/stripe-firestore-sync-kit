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
  /** The product metadata keys to keep, from the display catalogue. */
  readonly metadataKeys?: readonly string[] | undefined;
}

/** What one write did: nothing to report, or the reason it left the record alone. */
export type CatalogueWriteResult = { readonly skipped: string } | undefined;

/**
 * What to do when Stripe answers with nothing for the id. `tombstone` is for a deletion event, where Stripe is expected to have no object. `skip`
 * is for every other caller: an object the key cannot see (another account or sandbox in the same mode) or a race must not mark a stored record
 * deleted for good, so the record is left as it is and the answer says why.
 */
export type MissingRule = 'tombstone' | 'skip';

const gone = (observedAt: number): Tombstone => ({ active: false, deleted: true, observedAt });

/** The answer of a write attempt that the record store gives, mapped to what the caller sees. */
const outcome = (answer: 'written' | 'stale' | CatalogueWriteResult): CatalogueWriteResult => {
  if (answer === 'written') return undefined;
  if (answer === 'stale') return { skipped: 'deleted_record' }; // a deleted record is never written again
  return answer;
};

/**
 * Reads the stored revision, fetches the product from Stripe and writes what Stripe says only if the revision is unchanged; when the product
 * changed in between, the whole step starts again with a new fetch, up to the limit of `retryOnConflict`. An absent product is written as a tombstone
 * only when `missing` is `tombstone`, and is otherwise skipped with the code `not_found`.
 */
export function writeProduct(
  deps: CatalogueWriteDeps,
  id: string,
  missing: MissingRule = 'skip',
): Promise<CatalogueWriteResult> {
  return retryOnConflict(async () => {
    const expected = await deps.catalogue.productRevision(id);
    const observedAt = deps.now(); // taken before the fetch, after the revision was read
    const product = await deps.stripe.products.retrieve(id);
    if (product === null) {
      if (missing === 'skip') return { skipped: 'not_found' } as const;
      return deps.catalogue.applyProduct(id, gone(observedAt), expected);
    }
    const refused = modeRefusal(product.livemode, deps.mode);
    if (refused !== undefined) return { skipped: refused } as const;
    if (product.id !== id) return { skipped: 'object_mismatch' } as const;
    return deps.catalogue.applyProduct(
      id,
      productState(product, observedAt, deps.metadataKeys),
      expected,
    );
  }).then(outcome);
}

/** The same for a price. */
export function writePrice(
  deps: CatalogueWriteDeps,
  id: string,
  missing: MissingRule = 'skip',
): Promise<CatalogueWriteResult> {
  return retryOnConflict(async () => {
    const expected = await deps.catalogue.priceRevision(id);
    const observedAt = deps.now();
    const price = await deps.stripe.prices.retrieve(id);
    if (price === null) {
      if (missing === 'skip') return { skipped: 'not_found' } as const;
      return deps.catalogue.applyPrice(id, gone(observedAt), expected);
    }
    const refused = modeRefusal(price.livemode, deps.mode);
    if (refused !== undefined) return { skipped: refused } as const;
    if (price.id !== id) return { skipped: 'object_mismatch' } as const;
    return deps.catalogue.applyPrice(id, priceState(price, observedAt), expected);
  }).then(outcome);
}
