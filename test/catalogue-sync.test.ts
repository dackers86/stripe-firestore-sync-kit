import { describe, expect, it } from 'vitest';
import { syncCatalogue } from '../src/catalogue/sync.js';
import { createFirestoreCatalogueStore } from '../src/catalogue/firestore-catalogue-store.js';
import type {
  CatalogueListApi,
  CatalogueListParams,
  ListPage,
  PriceObject,
  ProductObject,
} from '../src/catalogue/types.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';

const NOW_MS = Date.parse('2026-11-20T12:00:00Z');
const pid = (n: number) => `prod_test_${String(n).padStart(4, '0')}`;
const rid = (n: number) => `price_test_${String(n).padStart(4, '0')}`;
const product = (n: number, over: Partial<ProductObject> = {}): ProductObject => ({
  id: pid(n),
  name: `Product ${String(n)}`,
  active: true,
  description: null,
  default_price: null,
  livemode: false,
  created: 1_798_765_000 + n,
  ...over,
});
const price = (n: number, over: Partial<PriceObject> = {}): PriceObject => ({
  id: rid(n),
  product: pid(n),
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

/** A fake list API with real paging: it answers `limit` items after `starting_after`, and records every request. */
function fakeApi(
  products: ProductObject[],
  prices: PriceObject[],
  failAt?: { kind: 'products' | 'prices'; page: number },
) {
  const requests: { kind: string; params: CatalogueListParams }[] = [];
  const pageOf = <T extends { id: string }>(
    kind: 'products' | 'prices',
    all: T[],
    params: CatalogueListParams,
  ): Promise<ListPage<T>> => {
    requests.push({ kind, params });
    if (failAt?.kind === kind && requests.filter((r) => r.kind === kind).length === failAt.page)
      return Promise.reject(new Error('stripe down'));
    const active = all.filter((x) => (x as unknown as { active: boolean }).active); // the API only lists what was asked for: active
    const start =
      params.starting_after === undefined
        ? 0
        : active.findIndex((x) => x.id === params.starting_after) + 1;
    const data = active.slice(start, start + params.limit);
    return Promise.resolve({ data, has_more: start + params.limit < active.length });
  };
  const api: CatalogueListApi = {
    products: { list: (p) => pageOf('products', products, p) },
    prices: { list: (p) => pageOf('prices', prices, p) },
  };
  return { api, requests };
}

describe('syncCatalogue', () => {
  it('lists active products and prices and writes each one', async () => {
    const db = createFakePaymentDb();
    const { api, requests } = fakeApi(
      [product(1), product(2, { active: false })],
      [price(1), price(2, { active: false })],
    );
    const result = await syncCatalogue({
      stripe: api,
      catalogue: createFirestoreCatalogueStore(db),
      now: () => NOW_MS,
    });
    expect(result).toEqual({ products: 1, prices: 1, refused: 0, stopped: 'complete' });
    expect([...db.docs.keys()].sort()).toEqual([
      `stripePrices/${rid(1)}`,
      `stripeProducts/${pid(1)}`,
    ]);
    expect(requests.length).toBeGreaterThan(0);
    for (const r of requests) expect(r.params).toMatchObject({ active: true });
  });

  it('pages with a limit of 100 and follows the cursor to the last page', async () => {
    const db = createFakePaymentDb();
    const products = Array.from({ length: 250 }, (_, i) => product(i + 1));
    const prices = Array.from({ length: 101 }, (_, i) => price(i + 1));
    const { api, requests } = fakeApi(products, prices);
    const result = await syncCatalogue({
      stripe: api,
      catalogue: createFirestoreCatalogueStore(db),
      now: () => NOW_MS,
    });
    expect(result).toEqual({ products: 250, prices: 101, refused: 0, stopped: 'complete' });
    const productRequests = requests.filter((r) => r.kind === 'products');
    expect(productRequests.map((r) => r.params.starting_after)).toEqual([
      undefined,
      pid(100),
      pid(200),
    ]);
    expect(requests.every((r) => r.params.limit === 100)).toBe(true);
    expect(requests.filter((r) => r.kind === 'prices')).toHaveLength(2);
    expect(db.docs.size).toBe(351);
  });

  it('uses a page size it was given, between 1 and 100, and refuses a bad one', async () => {
    const { api, requests } = fakeApi([product(1), product(2), product(3)], []);
    await syncCatalogue({
      stripe: api,
      catalogue: createFirestoreCatalogueStore(createFakePaymentDb()),
      pageSize: 2,
      now: () => NOW_MS,
    });
    expect(requests.filter((r) => r.kind === 'products').map((r) => r.params.limit)).toEqual([
      2, 2,
    ]);
    for (const pageSize of [0, 101, 1.5, -1]) {
      await expect(
        syncCatalogue({
          stripe: api,
          catalogue: createFirestoreCatalogueStore(createFakePaymentDb()),
          pageSize,
        }),
      ).rejects.toThrow(RangeError);
    }
  });

  it('stops at the most items it was told to read and says so', async () => {
    const db = createFakePaymentDb();
    const { api } = fakeApi(
      Array.from({ length: 30 }, (_, i) => product(i + 1)),
      Array.from({ length: 30 }, (_, i) => price(i + 1)),
    );
    const result = await syncCatalogue({
      stripe: api,
      catalogue: createFirestoreCatalogueStore(db),
      pageSize: 10,
      maxItems: 15,
      now: () => NOW_MS,
    });
    expect(result.stopped).toBe('max_items');
    expect(result.products).toBeLessThanOrEqual(20);
    expect(result.products + result.prices).toBeGreaterThan(0);
    await expect(
      syncCatalogue({ stripe: api, catalogue: createFirestoreCatalogueStore(db), maxItems: 0 }),
    ).rejects.toThrow(RangeError);
  });

  it('refuses a live-mode item and counts it, and never writes it', async () => {
    const db = createFakePaymentDb();
    const { api } = fakeApi(
      [product(1), product(2, { livemode: true })],
      [price(1, { livemode: true })],
    );
    const result = await syncCatalogue({
      stripe: api,
      catalogue: createFirestoreCatalogueStore(db),
      now: () => NOW_MS,
    });
    expect(result).toMatchObject({ products: 1, prices: 0, refused: 2 });
    expect([...db.docs.keys()]).toEqual([`stripeProducts/${pid(1)}`]);
  });

  it('is repeat-safe: a second run writes the same documents', async () => {
    const db = createFakePaymentDb();
    const { api } = fakeApi([product(1)], [price(1)]);
    const store = createFirestoreCatalogueStore(db);
    await syncCatalogue({ stripe: api, catalogue: store, now: () => NOW_MS });
    const once = structuredClone([...db.docs.entries()]);
    await syncCatalogue({ stripe: api, catalogue: store, now: () => NOW_MS });
    expect([...db.docs.entries()]).toEqual(once);
  });

  it('does not replace newer state that an event wrote while the sync was running', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreCatalogueStore(db);
    await store.applyPrice(rid(1), {
      productId: pid(1),
      active: false,
      currency: 'eur',
      unitAmount: 100,
      type: 'one_time',
      interval: null,
      intervalCount: null,
      lookupKey: null,
      created: 1,
      deleted: false,
      observedAt: NOW_MS + 5_000,
    });
    const { api } = fakeApi([product(1)], [price(1)]);
    await syncCatalogue({ stripe: api, catalogue: store, now: () => NOW_MS });
    expect(db.docs.get(`stripePrices/${rid(1)}`)?.['active']).toBe(false);
  });

  it('replaces older state, because each item carries the time its page was requested', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreCatalogueStore(db);
    await store.applyProduct(pid(1), {
      name: 'Stale',
      active: false,
      description: null,
      defaultPriceId: null,
      created: 1,
      deleted: false,
      observedAt: NOW_MS - 1_000,
    });
    const { api } = fakeApi([product(1)], []);
    await syncCatalogue({ stripe: api, catalogue: store, now: () => NOW_MS });
    expect(db.docs.get(`stripeProducts/${pid(1)}`)).toMatchObject({
      name: 'Product 1',
      active: true,
      observedAt: NOW_MS,
    });
  });

  it('lets a failing list or write reach the caller, and a retry finishes the work', async () => {
    const db = createFakePaymentDb();
    const failing = fakeApi(
      Array.from({ length: 150 }, (_, i) => product(i + 1)),
      [price(1)],
      { kind: 'products', page: 2 },
    );
    await expect(
      syncCatalogue({
        stripe: failing.api,
        catalogue: createFirestoreCatalogueStore(db),
        now: () => NOW_MS,
      }),
    ).rejects.toThrow('stripe down');
    const written = db.docs.size;
    expect(written).toBeGreaterThan(0);
    const ok = fakeApi(
      Array.from({ length: 150 }, (_, i) => product(i + 1)),
      [price(1)],
    );
    const result = await syncCatalogue({
      stripe: ok.api,
      catalogue: createFirestoreCatalogueStore(db),
      now: () => NOW_MS,
    });
    expect(result.products).toBe(150);
    expect(db.docs.size).toBe(151);
  });

  it('refuses an unusable client or store', async () => {
    const store = createFirestoreCatalogueStore(createFakePaymentDb());
    await expect(syncCatalogue({ stripe: {} as never, catalogue: store })).rejects.toThrow(
      TypeError,
    );
    await expect(
      syncCatalogue({ stripe: fakeApi([], []).api, catalogue: {} as never }),
    ).rejects.toThrow(TypeError);
  });
});
