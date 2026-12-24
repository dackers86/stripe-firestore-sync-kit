import { describe, expect, it } from 'vitest';
import { syncCatalogue } from '../src/catalogue/sync.js';
import { createFirestoreCatalogueStore } from '../src/catalogue/firestore-catalogue-store.js';
import type {
  CatalogueListApi,
  CatalogueListParams,
  CatalogueStripeClient,
  ListPage,
  PriceObject,
  ProductObject,
} from '../src/catalogue/types.js';
import { WriteConflictError } from '../src/retry-on-conflict.js';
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
  onRetrieve?: (kind: 'products' | 'prices', id: string) => Promise<void> | void,
) {
  const requests: { kind: string; params: CatalogueListParams }[] = [];
  const retrieved: string[] = [];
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
  const fetchOne = async <T extends { id: string }>(
    kind: 'products' | 'prices',
    all: T[],
    id: string,
  ): Promise<T | null> => {
    retrieved.push(id);
    const found = all.find((x) => x.id === id) ?? null;
    await onRetrieve?.(kind, id);
    return found;
  };
  const api: CatalogueListApi & CatalogueStripeClient = {
    products: {
      list: (p) => pageOf('products', products, p),
      retrieve: (id) => fetchOne('products', products, id),
    },
    prices: {
      list: (p) => pageOf('prices', prices, p),
      retrieve: (id) => fetchOne('prices', prices, id),
    },
  };
  return { api, requests, retrieved };
}

const STALE_PRODUCT = {
  name: 'Stale',
  active: false,
  description: null,
  defaultPriceId: null,
  images: [],
  created: 1,
  deleted: false,
  observedAt: NOW_MS - 1_000,
};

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
    expect(result).toEqual({
      products: 1,
      prices: 1,
      refused: 0,
      deletedRecords: 0,
      stopped: 'complete',
    });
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
    expect(result).toEqual({
      products: 250,
      prices: 101,
      refused: 0,
      deletedRecords: 0,
      stopped: 'complete',
    });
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

  it('stops at maxItems exactly, in the middle of a page, writes only the items up to the cap and asks for no further page', async () => {
    const db = createFakePaymentDb();
    const { api, requests } = fakeApi(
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
    expect(result).toEqual({
      products: 15,
      prices: 15,
      refused: 0,
      deletedRecords: 0,
      stopped: 'max_items',
    });
    expect(db.docs.size).toBe(30);
    expect([...db.docs.keys()].filter((k) => k.startsWith('stripeProducts/')).sort()).toEqual(
      Array.from({ length: 15 }, (_, i) => `stripeProducts/${pid(i + 1)}`).sort(),
    );
    expect(
      requests.filter((r) => r.kind === 'products').map((r) => r.params.starting_after),
    ).toEqual([undefined, pid(10)]);
    expect(requests.filter((r) => r.kind === 'prices')).toHaveLength(2);
  });

  it('stops without another page request when maxItems is an exact multiple of the page size and more items exist', async () => {
    const db = createFakePaymentDb();
    const { api, requests } = fakeApi(
      Array.from({ length: 30 }, (_, i) => product(i + 1)),
      [],
    );
    const result = await syncCatalogue({
      stripe: api,
      catalogue: createFirestoreCatalogueStore(db),
      pageSize: 10,
      maxItems: 20,
      now: () => NOW_MS,
    });
    expect(result).toMatchObject({ products: 20, stopped: 'max_items' });
    expect(requests.filter((r) => r.kind === 'products')).toHaveLength(2);
    expect(db.docs.size).toBe(20);
  });

  it('is complete, not cut, when maxItems equals the number of items, and when it is larger than the catalogue', async () => {
    for (const maxItems of [20, 21, 1000]) {
      const db = createFakePaymentDb();
      const { api, requests } = fakeApi(
        Array.from({ length: 20 }, (_, i) => product(i + 1)),
        Array.from({ length: 20 }, (_, i) => price(i + 1)),
      );
      const result = await syncCatalogue({
        stripe: api,
        catalogue: createFirestoreCatalogueStore(db),
        pageSize: 10,
        maxItems,
        now: () => NOW_MS,
      });
      expect(result, String(maxItems)).toEqual({
        products: 20,
        prices: 20,
        refused: 0,
        deletedRecords: 0,
        stopped: 'complete',
      });
      expect(requests.filter((r) => r.kind === 'products')).toHaveLength(2);
    }
  });

  it('does not get further on a second run with the same maxItems, and reads everything with a larger one', async () => {
    const db = createFakePaymentDb();
    const { api } = fakeApi(
      Array.from({ length: 30 }, (_, i) => product(i + 1)),
      [],
    );
    const run = (maxItems: number) =>
      syncCatalogue({
        stripe: api,
        catalogue: createFirestoreCatalogueStore(db),
        pageSize: 10,
        maxItems,
        now: () => NOW_MS,
      });
    await run(15);
    await expect(run(15)).resolves.toMatchObject({ products: 15, stopped: 'max_items' });
    expect(db.docs.size).toBe(15);
    await expect(run(30)).resolves.toMatchObject({ products: 30, stopped: 'complete' });
    expect(db.docs.size).toBe(30);
  });

  it('cuts at one item and refuses a maxItems below one', async () => {
    const db = createFakePaymentDb();
    const { api } = fakeApi([product(1), product(2)], [price(1), price(2)]);
    expect(
      await syncCatalogue({
        stripe: api,
        catalogue: createFirestoreCatalogueStore(db),
        pageSize: 100,
        maxItems: 1,
        now: () => NOW_MS,
      }),
    ).toEqual({ products: 1, prices: 1, refused: 0, deletedRecords: 0, stopped: 'max_items' });
    await expect(
      syncCatalogue({ stripe: api, catalogue: createFirestoreCatalogueStore(db), maxItems: 0 }),
    ).rejects.toThrow(RangeError);
  });

  it('counts a live-mode item that it reads towards maxItems, without writing it', async () => {
    const db = createFakePaymentDb();
    const { api } = fakeApi([product(1, { livemode: true }), product(2), product(3)], []);
    const result = await syncCatalogue({
      stripe: api,
      catalogue: createFirestoreCatalogueStore(db),
      pageSize: 10,
      maxItems: 2,
      now: () => NOW_MS,
    });
    expect(result).toEqual({
      products: 1,
      prices: 0,
      refused: 1,
      deletedRecords: 0,
      stopped: 'max_items',
    });
    expect([...db.docs.keys()]).toEqual([`stripeProducts/${pid(2)}`]);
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
    const snapshot = () =>
      [...db.docs.entries()].map(([path, data]) => [path, { ...data, revision: undefined }]); // every write sets a new revision mark
    const once = structuredClone(snapshot());
    await syncCatalogue({ stripe: api, catalogue: store, now: () => NOW_MS });
    expect(snapshot()).toEqual(once);
  });

  it('fetches again when an event wrote the record between the revision read and the write', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreCatalogueStore(db);
    let interfered = false;
    const { api, retrieved } = fakeApi([product(1)], [], undefined, async (kind) => {
      if (kind !== 'products' || interfered) return;
      interfered = true;
      await store.applyProduct(pid(1), STALE_PRODUCT, await store.productRevision(pid(1))); // an event writes meanwhile
    });
    const result = await syncCatalogue({ stripe: api, catalogue: store, now: () => NOW_MS });
    expect(result).toMatchObject({ products: 1, stopped: 'complete' });
    expect(retrieved).toEqual([pid(1), pid(1)]); // the second fetch followed the conflict
    expect(db.docs.get(`stripeProducts/${pid(1)}`)).toMatchObject({
      name: 'Product 1',
      active: true,
    });
  });

  it('fails the run, and keeps what was written, when one record keeps changing', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreCatalogueStore(db);
    const { api, retrieved } = fakeApi([product(1)], [], undefined, async () => {
      await store.applyProduct(pid(1), STALE_PRODUCT, await store.productRevision(pid(1)));
    });
    await expect(
      syncCatalogue({ stripe: api, catalogue: store, now: () => NOW_MS }),
    ).rejects.toBeInstanceOf(WriteConflictError);
    expect(retrieved).toHaveLength(5);
  });

  it('replaces older state with what Stripe says now', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreCatalogueStore(db);
    await store.applyProduct(pid(1), STALE_PRODUCT, 'absent');
    const { api } = fakeApi([product(1)], []);
    await syncCatalogue({ stripe: api, catalogue: store, now: () => NOW_MS });
    expect(db.docs.get(`stripeProducts/${pid(1)}`)).toMatchObject({
      name: 'Product 1',
      active: true,
      observedAt: NOW_MS,
    });
  });

  it('keeps a deleted product deleted and reports it apart from the items it wrote', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreCatalogueStore(db);
    await store.applyProduct(pid(1), { active: false, deleted: true, observedAt: 1 }, 'absent');
    const { api } = fakeApi([product(1)], []);
    const result = await syncCatalogue({ stripe: api, catalogue: store, now: () => NOW_MS });
    expect(result).toEqual({
      products: 0,
      prices: 0,
      refused: 0,
      deletedRecords: 1,
      stopped: 'complete',
    });
    expect(db.docs.get(`stripeProducts/${pid(1)}`)?.['deleted']).toBe(true);
  });

  it('keeps a deleted price deleted and reports it apart from the items it wrote', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreCatalogueStore(db);
    await store.applyPrice(rid(1), { active: false, deleted: true, observedAt: 1 }, 'absent');
    const { api } = fakeApi([], [price(1)]);
    const result = await syncCatalogue({ stripe: api, catalogue: store, now: () => NOW_MS });
    expect(result).toEqual({
      products: 0,
      prices: 0,
      refused: 0,
      deletedRecords: 1,
      stopped: 'complete',
    });
    expect(db.docs.get(`stripePrices/${rid(1)}`)?.['deleted']).toBe(true);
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

  it('refuses a client that lists but cannot retrieve, before it requests anything', async () => {
    const store = createFirestoreCatalogueStore(createFakePaymentDb());
    const { api, requests } = fakeApi([product(1)], [price(1)]);
    const noProductRetrieve = {
      products: { list: (p: CatalogueListParams) => api.products.list(p) },
      prices: api.prices,
    };
    const noPriceRetrieve = {
      products: api.products,
      prices: { list: (p: CatalogueListParams) => api.prices.list(p) },
    };
    for (const client of [noProductRetrieve, noPriceRetrieve]) {
      await expect(syncCatalogue({ stripe: client as never, catalogue: store })).rejects.toThrow(
        /retrieve/,
      );
    }
    expect(requests).toEqual([]);
  });
});
