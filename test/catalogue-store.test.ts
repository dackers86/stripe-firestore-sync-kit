import { describe, expect, it } from 'vitest';
import { createFirestoreCatalogueStore } from '../src/catalogue/firestore-catalogue-store.js';
import type { PriceState, ProductState } from '../src/catalogue/types.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';

const PRODUCT: ProductState = {
  name: 'Pro plan',
  active: true,
  description: 'All features',
  defaultPriceId: 'price_test_1',
  images: [],
  created: 1_798_765_000,
  deleted: false,
  observedAt: 1_000,
};
const PRICE: PriceState = {
  productId: 'prod_test_1',
  active: true,
  currency: 'eur',
  unitAmount: 1900,
  type: 'recurring',
  interval: 'month',
  intervalCount: 1,
  billingScheme: null,
  usageType: null,
  tiersMode: null,
  tiers: null,
  lookupKey: null,
  created: 1_798_765_000,
  deleted: false,
  observedAt: 1_000,
};

/** Writes with the revision just read, as a handler does, and answers what the store said. */
async function writeProduct(
  store: ReturnType<typeof createFirestoreCatalogueStore>,
  id: string,
  state: Parameters<typeof store.applyProduct>[1],
) {
  return store.applyProduct(id, state, await store.productRevision(id));
}
async function writePrice(
  store: ReturnType<typeof createFirestoreCatalogueStore>,
  id: string,
  state: Parameters<typeof store.applyPrice>[1],
) {
  return store.applyPrice(id, state, await store.priceRevision(id));
}
describe('createFirestoreCatalogueStore', () => {
  it('writes a product and a price under their ids, and reads them back', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreCatalogueStore(db);
    expect(await store.applyProduct('prod_test_1', PRODUCT)).toBe('written');
    expect(await store.applyPrice('price_test_1', PRICE)).toBe('written');
    expect(db.docs.get('stripeProducts/prod_test_1')).toEqual(PRODUCT);
    expect(db.docs.get('stripePrices/price_test_1')).toEqual(PRICE);
    expect(await store.getProduct('prod_test_1')).toEqual(PRODUCT);
    expect(await store.getPrice('price_test_1')).toEqual(PRICE);
    expect(await store.getPrice('price_missing')).toBeUndefined();
  });

  it('writes the same state twice without changing it (repeat-safe)', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreCatalogueStore(db);
    await store.applyPrice('price_test_1', PRICE);
    await store.applyPrice('price_test_1', PRICE);
    expect(db.docs.size).toBe(1);
    expect(db.docs.get('stripePrices/price_test_1')).toEqual(PRICE);
  });

  it('archives and revives: a later observation replaces an earlier one', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreCatalogueStore(db);
    await store.applyPrice('price_test_1', PRICE);
    await store.applyPrice('price_test_1', { ...PRICE, active: false, observedAt: 2_000 });
    expect(db.docs.get('stripePrices/price_test_1')?.['active']).toBe(false);
    await store.applyPrice('price_test_1', { ...PRICE, active: true, observedAt: 3_000 });
    expect(db.docs.get('stripePrices/price_test_1')?.['active']).toBe(true);
  });

  it('refuses to overwrite newer state with an older observation', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreCatalogueStore(db);
    await store.applyProduct('prod_test_1', { ...PRODUCT, name: 'New name', observedAt: 2_000 });
    expect(
      await store.applyProduct('prod_test_1', { ...PRODUCT, name: 'Old name', observedAt: 1_500 }),
    ).toBe('stale');
    expect(db.docs.get('stripeProducts/prod_test_1')?.['name']).toBe('New name');
    await store.applyPrice('price_test_1', { ...PRICE, unitAmount: 2500, observedAt: 2_000 });
    expect(
      await store.applyPrice('price_test_1', { ...PRICE, unitAmount: 100, observedAt: 1_500 }),
    ).toBe('stale');
    expect(db.docs.get('stripePrices/price_test_1')?.['unitAmount']).toBe(2500);
  });

  it('keeps a deleted product deleted, whatever is observed later', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreCatalogueStore(db);
    await store.applyProduct('prod_test_1', PRODUCT);
    expect(
      await store.applyProduct('prod_test_1', { active: false, deleted: true, observedAt: 2_000 }),
    ).toBe('written');
    expect(db.docs.get('stripeProducts/prod_test_1')).toEqual({
      ...PRODUCT,
      active: false,
      deleted: true,
      observedAt: 2_000,
    }); // the other fields stay
    expect(await store.applyProduct('prod_test_1', { ...PRODUCT, observedAt: 9_000 })).toBe(
      'stale',
    );
    expect(db.docs.get('stripeProducts/prod_test_1')?.['deleted']).toBe(true);
  });

  it('keeps a deleted price deleted, and writes a tombstone for a price it never saw', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreCatalogueStore(db);
    await store.applyPrice('price_test_9', { active: false, deleted: true, observedAt: 1_000 });
    expect(db.docs.get('stripePrices/price_test_9')).toEqual({
      active: false,
      deleted: true,
      observedAt: 1_000,
    });
    expect(await store.applyPrice('price_test_9', { ...PRICE, observedAt: 5_000 })).toBe('stale');
  });

  it('keeps fields it does not own', async () => {
    const db = createFakePaymentDb();
    db.docs.set('stripePrices/price_test_1', { ...PRICE, observedAt: 500, note: 'kept' });
    await createFirestoreCatalogueStore(db).applyPrice('price_test_1', PRICE);
    expect(db.docs.get('stripePrices/price_test_1')?.['note']).toBe('kept');
  });

  it('uses the collections it was given and refuses a bad name, a bad id or a bad database', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreCatalogueStore(db, {
      productsCollection: 'products',
      pricesCollection: 'prices',
    });
    await store.applyProduct('prod_test_1', PRODUCT);
    await store.applyPrice('price_test_1', PRICE);
    expect([...db.docs.keys()].sort()).toEqual(['prices/price_test_1', 'products/prod_test_1']);
    expect(() => createFirestoreCatalogueStore(db, { productsCollection: '../x' })).toThrow(
      TypeError,
    );
    expect(() => createFirestoreCatalogueStore(db, { pricesCollection: 'a/b' })).toThrow(TypeError);
    for (const id of ['a/b', '', '..', 'x'.repeat(300)]) {
      await expect(store.applyProduct(id, PRODUCT)).rejects.toThrow(TypeError);
      await expect(store.getPrice(id)).rejects.toThrow(TypeError);
    }
    expect(() => createFirestoreCatalogueStore({} as never)).toThrow(TypeError);
  });

  it('lets a failing commit reach the caller and writes nothing', async () => {
    const db = createFakePaymentDb();
    db.failNextCommit = new Error('store down');
    await expect(
      createFirestoreCatalogueStore(db).applyPrice('price_test_1', PRICE),
    ).rejects.toThrow('store down');
    expect(db.docs.size).toBe(0);
  });
});

describe('createFirestoreCatalogueStore, by revision', () => {
  it('reads `absent` for a record it does not have, and a new mark after every write', async () => {
    const store = createFirestoreCatalogueStore(createFakePaymentDb());
    expect(await store.productRevision('prod_test_1')).toBe('absent');
    expect(await store.priceRevision('price_test_1')).toBe('absent');
    await writeProduct(store, 'prod_test_1', PRODUCT);
    const first = await store.productRevision('prod_test_1');
    expect(first).not.toBe('absent');
    await writeProduct(store, 'prod_test_1', PRODUCT);
    expect(await store.productRevision('prod_test_1')).not.toBe(first);
  });

  it('answers conflict, and writes nothing, when the record changed after the revision was read', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreCatalogueStore(db);
    await writeProduct(store, 'prod_test_1', PRODUCT);
    const read = await store.productRevision('prod_test_1');
    await writeProduct(store, 'prod_test_1', { ...PRODUCT, name: 'Newer name' }); // another writer
    expect(await store.applyProduct('prod_test_1', { ...PRODUCT, name: 'Older name' }, read)).toBe(
      'conflict',
    );
    expect(db.docs.get('stripeProducts/prod_test_1')?.['name']).toBe('Newer name');
    await writePrice(store, 'price_test_1', PRICE);
    const priceRead = await store.priceRevision('price_test_1');
    await writePrice(store, 'price_test_1', { ...PRICE, unitAmount: 2500 });
    expect(await store.applyPrice('price_test_1', { ...PRICE, unitAmount: 100 }, priceRead)).toBe(
      'conflict',
    );
    expect(db.docs.get('stripePrices/price_test_1')?.['unitAmount']).toBe(2500);
  });

  it('answers conflict for a record that appeared after `absent` was read', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreCatalogueStore(db);
    const read = await store.productRevision('prod_test_1');
    await writeProduct(store, 'prod_test_1', PRODUCT);
    expect(await store.applyProduct('prod_test_1', { ...PRODUCT, name: 'Other' }, read)).toBe(
      'conflict',
    );
    expect(db.docs.get('stripeProducts/prod_test_1')?.['name']).toBe('Pro plan');
  });

  it('reads a document written before the revision existed as a legacy record', async () => {
    const db = createFakePaymentDb();
    db.docs.set('stripeProducts/prod_test_1', { ...PRODUCT, observedAt: 500 }); // no `revision` field
    db.docs.set('stripePrices/price_test_1', { ...PRICE, observedAt: 500 });
    const store = createFirestoreCatalogueStore(db);
    expect(await store.productRevision('prod_test_1')).toBe('@500');
    expect(await store.priceRevision('price_test_1')).toBe('@500');
    expect(await writeProduct(store, 'prod_test_1', { ...PRODUCT, name: 'Renamed' })).toBe(
      'written',
    );
    expect(await store.applyPrice('price_test_1', PRICE, '@499')).toBe('conflict');
    expect(await store.applyPrice('price_test_1', PRICE, '@500')).toBe('written');
    expect(db.docs.get('stripeProducts/prod_test_1')?.['name']).toBe('Renamed');
    expect(typeof db.docs.get('stripeProducts/prod_test_1')?.['revision']).toBe('string');
    expect(typeof db.docs.get('stripePrices/price_test_1')?.['revision']).toBe('string');
  });

  it('lets only one of several simultaneous writes to one product win each round', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreCatalogueStore(db);
    await writeProduct(store, 'prod_test_1', PRODUCT);
    const read = await store.productRevision('prod_test_1');
    const answers = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        store.applyProduct('prod_test_1', { ...PRODUCT, name: `Name ${String(i)}` }, read),
      ),
    );
    expect(answers.filter((a) => a === 'written')).toHaveLength(1);
    expect(answers.filter((a) => a === 'conflict')).toHaveLength(19);
    const winner = answers.indexOf('written');
    expect(db.docs.get('stripeProducts/prod_test_1')?.['name']).toBe(`Name ${String(winner)}`);
  });

  it('writes a tombstone over a product that changed meanwhile', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreCatalogueStore(db);
    await writeProduct(store, 'prod_test_1', PRODUCT);
    const read = await store.productRevision('prod_test_1');
    await writeProduct(store, 'prod_test_1', { ...PRODUCT, name: 'Newer name' });
    expect(
      await store.applyProduct(
        'prod_test_1',
        { active: false, deleted: true, observedAt: 3 },
        read,
      ),
    ).toBe('written');
    expect(db.docs.get('stripeProducts/prod_test_1')?.['deleted']).toBe(true);
  });
});
