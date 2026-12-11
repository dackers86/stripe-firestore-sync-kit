import { describe, expect, it } from 'vitest';
import { createCatalogueLookup } from '../../src/catalogue/lookup.js';
import { createFirestoreCatalogueStore } from '../../src/catalogue/firestore-catalogue-store.js';
import { syncCatalogue } from '../../src/catalogue/sync.js';
import type {
  CatalogueListApi,
  CatalogueStripeClient,
  PriceObject,
  ProductObject,
} from '../../src/catalogue/types.js';
import { emulatorDb, uniqueCollection } from './support.js';

const product = (n: number): ProductObject => ({
  id: `prod_test_${String(n)}`,
  name: `Product ${String(n)}`,
  active: true,
  description: null,
  default_price: null,
  livemode: false,
  created: 1_798_765_000 + n,
});
const price = (n: number, over: Partial<PriceObject> = {}): PriceObject => ({
  id: `price_test_${String(n)}`,
  product: `prod_test_${String(n)}`,
  active: true,
  currency: 'eur',
  unit_amount: 100 * n,
  type: 'one_time',
  recurring: null,
  lookup_key: null,
  livemode: false,
  created: 1_798_765_000 + n,
  ...over,
});

function names() {
  return {
    productsCollection: uniqueCollection('products'),
    pricesCollection: uniqueCollection('prices'),
  };
}

function pagedApi(
  products: ProductObject[],
  prices: PriceObject[],
): CatalogueListApi & CatalogueStripeClient {
  const page = <T extends { id: string }>(
    all: T[],
    params: { limit: number; starting_after?: string },
  ) => {
    const start =
      params.starting_after === undefined
        ? 0
        : all.findIndex((x) => x.id === params.starting_after) + 1;
    return Promise.resolve({
      data: all.slice(start, start + params.limit),
      has_more: start + params.limit < all.length,
    });
  };
  return {
    products: {
      list: (p) => page(products, p),
      retrieve: (id) => Promise.resolve(products.find((x) => x.id === id) ?? null),
    },
    prices: {
      list: (p) => page(prices, p),
      retrieve: (id) => Promise.resolve(prices.find((x) => x.id === id) ?? null),
    },
  };
}

describe('the catalogue on the emulator', () => {
  it('syncs more than one page of active products and prices and sells them through the lookup', async () => {
    const db = emulatorDb();
    const options = names();
    const store = createFirestoreCatalogueStore(db, options);
    const result = await syncCatalogue({
      stripe: pagedApi(
        Array.from({ length: 120 }, (_, i) => product(i + 1)),
        Array.from({ length: 120 }, (_, i) =>
          price(
            i + 1,
            i === 0
              ? { type: 'recurring', recurring: { interval: 'month', interval_count: 1 } }
              : {},
          ),
        ),
      ),
      catalogue: store,
      pageSize: 50,
    });
    expect(result).toEqual({ products: 120, prices: 120, refused: 0, stopped: 'complete' });
    expect((await db.collection(options.productsCollection).get()).size).toBe(120);
    expect((await db.collection(options.pricesCollection).get()).size).toBe(120);
    const lookup = createCatalogueLookup(store);
    expect(await lookup.lookup('price_test_1')).toBe('subscription');
    expect(await lookup.lookup('price_test_2')).toBe('payment');
    expect(await lookup.lookup('price_test_999')).toBeUndefined();
  });

  it('refuses an older observation, keeps a deleted price deleted and keeps fields it does not own', async () => {
    const db = emulatorDb();
    const options = names();
    const store = createFirestoreCatalogueStore(db, options);
    const state = {
      productId: 'prod_test_1',
      active: true,
      currency: 'eur',
      unitAmount: 1,
      type: 'one_time',
      interval: null,
      intervalCount: null,
      billingScheme: null,
      usageType: null,
      tiersMode: null,
      tiers: null,
      lookupKey: null,
      created: 1,
      deleted: false,
      observedAt: 2_000,
    };
    await db
      .collection(options.pricesCollection)
      .doc('price_test_1')
      .set({ ...state, observedAt: 1_000, note: 'kept' });
    expect(
      await store.applyPrice('price_test_1', { ...state, observedAt: 500, unitAmount: 99 }),
    ).toBe('stale');
    expect(await store.applyPrice('price_test_1', state)).toBe('written');
    expect(
      (await db.collection(options.pricesCollection).doc('price_test_1').get()).data(),
    ).toMatchObject({ note: 'kept', unitAmount: 1 });
    expect(
      await store.applyPrice('price_test_1', { active: false, deleted: true, observedAt: 3_000 }),
    ).toBe('written');
    expect(await store.applyPrice('price_test_1', { ...state, observedAt: 9_000 })).toBe('stale');
    expect(
      (await db.collection(options.pricesCollection).doc('price_test_1').get()).data(),
    ).toMatchObject({ note: 'kept', unitAmount: 1, active: false, deleted: true });
  });
});
