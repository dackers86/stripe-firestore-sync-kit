import { describe, expect, it } from 'vitest';
import { syncCatalogue } from '../src/catalogue/sync.js';
import { createFirestoreCatalogueStore } from '../src/catalogue/firestore-catalogue-store.js';
import type { DisplayCatalogue } from '../src/catalogue/display.js';
import type {
  CatalogueListApi,
  CatalogueStore,
  CatalogueStripeClient,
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

/** Stripe as it is now: `listed` is what the active listing returns; `retrievable` is what a fetch by id returns (an absent id is gone). */
function fakeStripe(state: { products: ProductObject[]; prices: PriceObject[] }) {
  const retrieved: string[] = [];
  const page = <T extends { id: string; active: boolean }>(all: T[]) =>
    Promise.resolve({ data: all.filter((x) => x.active), has_more: false });
  const one = <T extends { id: string }>(all: T[], id: string) => {
    retrieved.push(id);
    return Promise.resolve(all.find((x) => x.id === id) ?? null);
  };
  const api: CatalogueListApi & CatalogueStripeClient = {
    products: { list: () => page(state.products), retrieve: (id) => one(state.products, id) },
    prices: { list: () => page(state.prices), retrieve: (id) => one(state.prices, id) },
  };
  return { api, retrieved };
}

/** A catalogue that was synced while the items were active, then Stripe changed with no event reaching the kit. */
async function syncedThenChanged() {
  const db = createFakePaymentDb();
  const store = createFirestoreCatalogueStore(db);
  const state = {
    products: [product(1), product(2)],
    prices: [price(1), price(2)],
  };
  const first = fakeStripe(state);
  await syncCatalogue({ stripe: first.api, catalogue: store, now: () => NOW_MS });
  return { db, store, state };
}

describe('syncCatalogue with reconcile', () => {
  it('leaves a product archived without an event as it is by default, which is what the option is for', async () => {
    const { db, store, state } = await syncedThenChanged();
    state.products[1] = product(2, { active: false });
    state.prices[1] = price(2, { active: false });
    await syncCatalogue({ stripe: fakeStripe(state).api, catalogue: store, now: () => NOW_MS + 1 });
    expect(db.docs.get(`stripeProducts/${pid(2)}`)).toMatchObject({ active: true });
    expect(db.docs.get(`stripePrices/${rid(2)}`)).toMatchObject({ active: true });
  });

  it('fetches a stored active product and price that the active listing no longer has, and writes what Stripe says', async () => {
    const { db, store, state } = await syncedThenChanged();
    state.products[1] = product(2, { active: false });
    state.prices[1] = price(2, { active: false });
    const stripe = fakeStripe(state);
    const result = await syncCatalogue({
      stripe: stripe.api,
      catalogue: store,
      reconcile: true,
      now: () => NOW_MS + 1,
    });
    expect(result).toEqual({
      products: 1,
      prices: 1,
      refused: 0,
      deletedRecords: 0,
      stopped: 'complete',
      reconciled: {
        products: 1,
        prices: 1,
        gone: { products: 0, prices: 0 },
        goneIds: { products: [], prices: [] },
        complete: true,
      },
    });
    expect(db.docs.get(`stripeProducts/${pid(2)}`)).toMatchObject({ active: false });
    expect(db.docs.get(`stripePrices/${rid(2)}`)).toMatchObject({ active: false });
    // the listed items were written once by the walk; only the two missing ones were fetched by the reconcile
    expect(stripe.retrieved.filter((id) => id === pid(2) || id === rid(2))).toEqual([
      pid(2),
      rid(2),
    ]);
  });

  it('leaves a stored active item alone when Stripe returns nothing for it', async () => {
    const { db, store, state } = await syncedThenChanged();
    state.products.splice(1, 1);
    state.prices.splice(1, 1);
    const before = structuredClone(db.docs.get(`stripeProducts/${pid(2)}`));
    const result = await syncCatalogue({
      stripe: fakeStripe(state).api,
      catalogue: store,
      reconcile: true,
      now: () => NOW_MS + 1,
    });
    // Stripe has nothing for them: they are reported apart, not as repaired, and stay as stored
    expect(result.reconciled).toEqual({
      products: 0,
      prices: 0,
      gone: { products: 1, prices: 1 },
      goneIds: { products: [pid(2)], prices: [rid(2)] },
      complete: true,
    });
    expect(db.docs.get(`stripeProducts/${pid(2)}`)).toEqual(before);
    expect(db.docs.get(`stripeProducts/${pid(2)}`)).not.toMatchObject({ deleted: true });
  });

  it('lists the id of a gone price, with no gone product', async () => {
    const { db, store, state } = await syncedThenChanged();
    state.prices.splice(1, 1);
    const result = await syncCatalogue({
      stripe: fakeStripe(state).api,
      catalogue: store,
      reconcile: true,
      now: () => NOW_MS + 1,
    });
    expect(result.reconciled?.goneIds).toEqual({ products: [], prices: [rid(2)] });
    expect(db.docs.get(`stripePrices/${rid(2)}`)).toMatchObject({ active: true });
  });

  it('counts a stored product that Stripe returns in live mode as refused, not as repaired', async () => {
    const { db, store, state } = await syncedThenChanged();
    state.products[1] = product(2, { active: false, livemode: true });
    state.prices[1] = price(2, { active: false });
    const result = await syncCatalogue({
      stripe: fakeStripe(state).api,
      catalogue: store,
      reconcile: true,
      now: () => NOW_MS + 1,
    });
    expect(result.refused).toBe(1);
    expect(result.reconciled).toEqual({
      products: 0,
      prices: 1,
      gone: { products: 0, prices: 0 },
      goneIds: { products: [], prices: [] },
      complete: true,
    });
    // the record stays as it was stored: a live object is never written by a test-mode client
    expect(db.docs.get(`stripeProducts/${pid(2)}`)).toMatchObject({ active: true });
  });

  it('does not fetch anything extra when every stored active item is still listed', async () => {
    const { store, state } = await syncedThenChanged();
    const stripe = fakeStripe(state);
    const result = await syncCatalogue({
      stripe: stripe.api,
      catalogue: store,
      reconcile: true,
      now: () => NOW_MS + 1,
    });
    expect(result.reconciled).toEqual({
      products: 0,
      prices: 0,
      gone: { products: 0, prices: 0 },
      goneIds: { products: [], prices: [] },
      complete: true,
    });
    expect(stripe.retrieved).toHaveLength(4); // each listed item fetched once, by the walk
  });

  it('refreshes the display document of a reconciled product, and of the product of a reconciled price', async () => {
    const { store, state } = await syncedThenChanged();
    state.products[1] = product(2, { active: false });
    state.prices[1] = price(2, { active: false });
    const refreshed: string[] = [];
    const display: DisplayCatalogue = {
      refresh: (id) => {
        refreshed.push(id);
        return Promise.resolve('removed');
      },
    };
    await syncCatalogue({
      stripe: fakeStripe(state).api,
      catalogue: store,
      display,
      reconcile: true,
      now: () => NOW_MS + 1,
    });
    expect(refreshed.sort()).toEqual([pid(1), pid(2)]);
  });

  it('does not reconcile when the run stopped at maxItems, because the listing is then incomplete', async () => {
    const { store, state } = await syncedThenChanged();
    const stripe = fakeStripe(state);
    const result = await syncCatalogue({
      stripe: stripe.api,
      catalogue: store,
      reconcile: true,
      maxItems: 1,
      now: () => NOW_MS + 1,
    });
    expect(result.stopped).toBe('max_items');
    expect(result.reconciled).toEqual({
      products: 0,
      prices: 0,
      gone: { products: 0, prices: 0 },
      goneIds: { products: [], prices: [] },
      complete: false,
    });
    expect(stripe.retrieved).toEqual([pid(1), rid(1)]);
  });

  it('says the check is incomplete when the store lists as many active items as maxItems', async () => {
    const { store, state } = await syncedThenChanged();
    // the store may hold more active items than it returned: the second product and price are not checked
    const capped: CatalogueStore = {
      ...store,
      listActive: () => Promise.resolve({ products: [pid(1), pid(2)], prices: [rid(1), rid(2)] }),
    };
    const result = await syncCatalogue({
      stripe: fakeStripe(state).api,
      catalogue: capped,
      reconcile: true,
      maxItems: 2,
      now: () => NOW_MS + 1,
    });
    expect(result.stopped).toBe('complete');
    expect(result.reconciled).toEqual({
      products: 0,
      prices: 0,
      gone: { products: 0, prices: 0 },
      goneIds: { products: [], prices: [] },
      complete: false,
    });
  });

  it('refuses reconcile with a store that cannot list its active items, before it requests anything', async () => {
    const { store, state } = await syncedThenChanged();
    const withoutList: CatalogueStore = {
      productRevision: (id) => store.productRevision(id),
      applyProduct: (id, s, e) => store.applyProduct(id, s, e),
      priceRevision: (id) => store.priceRevision(id),
      applyPrice: (id, s, e) => store.applyPrice(id, s, e),
      getProduct: (id) => store.getProduct(id),
      getPrice: (id) => store.getPrice(id),
    };
    const stripe = fakeStripe(state);
    await expect(
      syncCatalogue({ stripe: stripe.api, catalogue: withoutList, reconcile: true }),
    ).rejects.toThrow(/listActive/);
    expect(stripe.retrieved).toEqual([]);
  });
});

describe('the Firestore catalogue store listActive', () => {
  it('lists the ids of active, not deleted, products and prices, at most `limit` of each', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreCatalogueStore(db);
    db.docs.set(`stripeProducts/${pid(1)}`, { active: true, deleted: false });
    db.docs.set(`stripeProducts/${pid(2)}`, { active: false, deleted: false });
    db.docs.set(`stripeProducts/${pid(3)}`, { active: false, deleted: true });
    db.docs.set(`stripeProducts/${pid(4)}`, { active: true, deleted: false });
    db.docs.set(`stripePrices/${rid(1)}`, { active: true, deleted: false });
    db.docs.set(`stripePrices/${rid(2)}`, { active: false, deleted: true });
    expect(await store.listActive?.(10)).toEqual({
      products: [pid(1), pid(4)],
      prices: [rid(1)],
    });
    expect((await store.listActive?.(1))?.products).toHaveLength(1);
  });
});
