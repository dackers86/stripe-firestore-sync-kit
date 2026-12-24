import { describe, expect, it } from 'vitest';
import { createFirestoreDisplayCatalogue, displayProduct } from '../src/catalogue/display.js';
import { createFirestoreCatalogueStore } from '../src/catalogue/firestore-catalogue-store.js';
import { createCatalogueHandlers } from '../src/catalogue/handlers.js';
import { syncCatalogue } from '../src/catalogue/sync.js';
import type {
  CatalogueListApi,
  CatalogueStripeClient,
  PriceObject,
  ProductObject,
} from '../src/catalogue/types.js';
import type { WebhookEvent } from '../src/webhook/handler.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';

/** A product id of the integrator's own: Stripe allows letters, numbers, `_` and `-` (seen in test mode on 21 Dec 2026). */
const CUSTOM = 'gold-plan_1';

const product = (id: string): ProductObject => ({
  id,
  name: 'Gold',
  active: true,
  description: null,
  default_price: null,
  livemode: false,
  created: 1_798_765_000,
});
const price = (id: string, productId: string): PriceObject => ({
  id,
  product: productId,
  active: true,
  currency: 'eur',
  unit_amount: 100,
  type: 'one_time',
  recurring: null,
  lookup_key: null,
  livemode: false,
  created: 1_798_765_000,
});

function api(products: ProductObject[], prices: PriceObject[]) {
  const retrieved: string[] = [];
  const find = <T extends { id: string }>(all: T[], id: string): Promise<T | null> => {
    retrieved.push(id);
    return Promise.resolve(all.find((x) => x.id === id) ?? null);
  };
  const stripe: CatalogueListApi & CatalogueStripeClient = {
    products: {
      list: () => Promise.resolve({ data: products, has_more: false }),
      retrieve: (id) => find(products, id),
    },
    prices: {
      list: () => Promise.resolve({ data: prices, has_more: false }),
      retrieve: (id) => find(prices, id),
    },
  };
  return { stripe, retrieved };
}

const event = (type: string, id: string) =>
  ({ id: 'evt_test_1', type, data: { object: { id } } }) as unknown as WebhookEvent;

describe('catalogue ids of the integrator’s own', () => {
  it('syncs a product id with a hyphen, and skips and counts what it cannot hold', async () => {
    const db = createFakePaymentDb();
    const { stripe } = api(
      [product(CUSTOM), product('__reserved__')],
      [price('price_test_1', CUSTOM), price('gold-monthly', CUSTOM)], // the second is an old plan id
    );
    const result = await syncCatalogue({
      stripe,
      catalogue: createFirestoreCatalogueStore(db),
    });
    expect(result).toEqual({
      products: 1,
      prices: 1,
      refused: 2,
      deletedRecords: 0,
      stopped: 'complete',
    });
    expect([...db.docs.keys()].sort()).toEqual([
      'stripePrices/price_test_1',
      `stripeProducts/${CUSTOM}`,
    ]);
  });

  it('writes a product event for a hyphen id, and skips an old plan id with a code', async () => {
    const db = createFakePaymentDb();
    const { stripe, retrieved } = api([product(CUSTOM)], [price('gold-monthly', CUSTOM)]);
    const handlers = createCatalogueHandlers({
      stripe,
      catalogue: createFirestoreCatalogueStore(db),
    });
    await handlers['product.updated']?.(event('product.updated', CUSTOM));
    expect(db.docs.has(`stripeProducts/${CUSTOM}`)).toBe(true);
    expect(await handlers['price.updated']?.(event('price.updated', 'gold-monthly'))).toEqual({
      skipped: 'unsupported_id',
    });
    expect(retrieved).toEqual([CUSTOM]);
  });

  it('accepts a hyphen product id in the display catalogue', async () => {
    const display = createFirestoreDisplayCatalogue(createFakePaymentDb());
    await expect(display.listIds(CUSTOM, 5)).resolves.toEqual([]);
    await expect(display.replace(CUSTOM, null)).resolves.toBe('unchanged');
  });
});

describe('an old plan an earlier sync wrote', () => {
  it('is left out of the display document', () => {
    const data = { active: true, unitAmount: 100, currency: 'eur', type: 'one_time' };
    const shown = displayProduct({ active: true, name: 'Gold' }, [
      { id: 'gold-monthly', data },
      { id: 'price_test_1', data },
    ]);
    expect(shown?.prices.map((p) => p.id)).toEqual(['price_test_1']);
    expect(
      displayProduct({ active: true, name: 'Gold' }, [{ id: 'gold-monthly', data }]),
    ).toBeNull();
  });
});
