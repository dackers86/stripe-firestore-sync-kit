import { describe, expect, it } from 'vitest';
import { createFirestoreDisplayCatalogue, displayProduct } from '../src/catalogue/display.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';

const PRODUCT = {
  name: 'Pro plan',
  active: true,
  description: 'All features',
  defaultPriceId: 'price_test_2',
  images: ['https://files.example.test/pro.png'],
  deleted: false,
  created: 1,
  observedAt: 5,
  secretField: 'must not be copied',
};
const row = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  data: {
    productId: 'prod_test_1',
    active: true,
    deleted: false,
    currency: 'eur',
    unitAmount: 1900,
    type: 'recurring',
    interval: 'month',
    intervalCount: 1,
    billingScheme: 'per_unit',
    usageType: 'licensed',
    taxBehavior: 'inclusive',
    lookupKey: 'internal-key',
    ...over,
  },
});

describe('displayProduct', () => {
  it('projects display fields only, with prices sorted by currency, amount and id', () => {
    const doc = displayProduct(PRODUCT, [
      row('price_test_3', { currency: 'usd', unitAmount: 100 }),
      row('price_test_2', { unitAmount: 2900 }),
      row('price_test_1'),
    ]);
    expect(doc).toEqual({
      name: 'Pro plan',
      description: 'All features',
      images: ['https://files.example.test/pro.png'],
      defaultPriceId: 'price_test_2',
      prices: [
        {
          id: 'price_test_1',
          amount: 1900,
          currency: 'eur',
          taxBehavior: 'inclusive',
          type: 'recurring',
          interval: 'month',
          intervalCount: 1,
        },
        {
          id: 'price_test_2',
          amount: 2900,
          currency: 'eur',
          taxBehavior: 'inclusive',
          type: 'recurring',
          interval: 'month',
          intervalCount: 1,
        },
        {
          id: 'price_test_3',
          amount: 100,
          currency: 'usd',
          taxBehavior: 'inclusive',
          type: 'recurring',
          interval: 'month',
          intervalCount: 1,
        },
      ],
    });
    const text = JSON.stringify(doc);
    for (const leak of [
      'secretField',
      'lookupKey',
      'internal-key',
      'observedAt',
      'productId',
      'prod_test_1',
    ]) {
      expect(text).not.toContain(leak);
    }
  });

  it('leaves out a price that charges per group of units, and keeps the rest', () => {
    const doc = displayProduct(PRODUCT, [
      row('price_test_1'),
      row('price_test_2', { transformQuantity: { divideBy: 5, round: 'up' } }),
      row('price_test_3', { transformQuantity: null }),
    ]);
    expect(doc?.prices.map((p) => p.id)).toEqual(['price_test_1', 'price_test_3']);
    expect(
      displayProduct(PRODUCT, [row('price_test_2', { transformQuantity: { divideBy: 2 } })]),
    ).toBeNull();
  });

  it('shows a price of an older record that has no such field', () => {
    expect(displayProduct(PRODUCT, [row('price_test_1')])?.prices).toHaveLength(1);
  });

  it('gives the tax behaviour of each price, and null for a value it does not know', () => {
    const doc = displayProduct(PRODUCT, [
      row('price_a', { taxBehavior: 'exclusive' }),
      row('price_b', { taxBehavior: 'unspecified' }),
      row('price_c', { taxBehavior: undefined }), // a record written before the field was kept
      row('price_d', { taxBehavior: 'other' }),
    ]);
    expect(doc?.prices.map((p) => p.taxBehavior)).toEqual(['exclusive', 'unspecified', null, null]);
  });

  it('sorts by amount before id within a currency, and by id when the amounts are equal', () => {
    const ids = (rows: ReturnType<typeof row>[]) =>
      displayProduct(PRODUCT, rows)?.prices.map((p) => p.id);
    expect(ids([row('price_a', { unitAmount: 900 }), row('price_b', { unitAmount: 100 })])).toEqual(
      ['price_b', 'price_a'],
    );
    expect(ids([row('price_d', { unitAmount: 100 }), row('price_c', { unitAmount: 100 })])).toEqual(
      ['price_c', 'price_d'],
    );
  });

  it('has no document for a missing, inactive, deleted or nameless product', () => {
    const prices = [row('price_test_1')];
    expect(displayProduct(undefined, prices)).toBeNull();
    expect(displayProduct({ ...PRODUCT, active: false }, prices)).toBeNull();
    expect(displayProduct({ ...PRODUCT, deleted: true }, prices)).toBeNull();
    expect(displayProduct({ ...PRODUCT, name: '' }, prices)).toBeNull();
    expect(displayProduct({ ...PRODUCT, name: 5 }, prices)).toBeNull();
  });

  it('leaves out inactive, deleted, tiered, metered and amountless prices, and a product with none has no document', () => {
    const bad = [
      row('price_a', { active: false }),
      row('price_b', { deleted: true }),
      row('price_c', { billingScheme: 'tiered', unitAmount: null }),
      row('price_c2', { billingScheme: 'tiered', unitAmount: 100 }),
      row('price_d', { usageType: 'metered' }),
      row('price_e', { unitAmount: null }),
      row('price_f', { unitAmount: 12.5 }),
      row('price_g', { unitAmount: -1 }),
      row('price_h', { currency: 5 }),
      row('price_i', { type: undefined }),
    ];
    expect(displayProduct(PRODUCT, bad)).toBeNull();
    const doc = displayProduct(PRODUCT, [...bad, row('price_test_2')]);
    expect(doc?.prices.map((p) => p.id)).toEqual(['price_test_2']);
  });

  it('shows a free price (amount 0), a one-time price without an interval, and nulls for missing fields', () => {
    const doc = displayProduct(
      { name: 'Free', active: true, defaultPriceId: 'price_gone', images: 'x' },
      [
        row('price_test_1', {
          unitAmount: 0,
          type: 'one_time',
          interval: null,
          intervalCount: null,
        }),
      ],
    );
    expect(doc).toEqual({
      name: 'Free',
      description: null,
      images: [],
      defaultPriceId: null, // price_gone is not one of the shown prices
      prices: [
        {
          id: 'price_test_1',
          amount: 0,
          currency: 'eur',
          taxBehavior: 'inclusive',
          type: 'one_time',
          interval: null,
          intervalCount: null,
        },
      ],
    });
  });
});

describe('public metadata', () => {
  const product = {
    ...PRODUCT,
    metadata: { features: 'Exports,  API', order: '2', internalNote: 'not listed', blank: '  ' },
  };
  const rows = [row('price_test_1')];

  it('is left out unless a key is listed', () => {
    expect(displayProduct(product, rows)).not.toHaveProperty('metadata');
    expect(displayProduct(product, rows, [])).not.toHaveProperty('metadata');
    expect(displayProduct(product, rows, ['missing', 'blank'])).not.toHaveProperty('metadata');
    expect(createFirestoreDisplayCatalogue(createFakePaymentDb()).publicMetadataKeys).toEqual([]);
  });

  it('holds the listed keys and no other', () => {
    const doc = displayProduct(product, rows, ['features', 'order', 'toString']);
    expect(doc?.metadata).toEqual({ features: 'Exports, API', order: '2' });
    expect(JSON.stringify(doc)).not.toContain('not listed');
  });

  it('is published by refresh, and removed when the key is no longer listed', async () => {
    const db = createFakePaymentDb();
    db.docs.set('stripeProducts/prod_test_1', product);
    db.docs.set('stripePrices/price_test_1', row('price_test_1').data);
    await createFirestoreDisplayCatalogue(db, { publicMetadataKeys: ['order'] }).refresh(
      'prod_test_1',
    );
    expect(db.docs.get('stripeCatalogueDisplay/prod_test_1')).toMatchObject({
      metadata: { order: '2' },
    });
    await createFirestoreDisplayCatalogue(db).refresh('prod_test_1');
    expect(db.docs.get('stripeCatalogueDisplay/prod_test_1')).not.toHaveProperty('metadata');
  });

  it('refuses a list that is not a list of metadata keys', () => {
    const db = createFakePaymentDb();
    for (const publicMetadataKeys of [
      'order',
      [''],
      ['a'.repeat(41)],
      ['a[0]'],
      ['__name__'],
      [5],
      Array.from({ length: 51 }, (_, i) => `k${String(i)}`),
    ]) {
      expect(() =>
        createFirestoreDisplayCatalogue(db, {
          publicMetadataKeys: publicMetadataKeys as readonly string[],
        }),
      ).toThrow(TypeError);
    }
  });
});

describe('createFirestoreDisplayCatalogue', () => {
  const seed = (db: ReturnType<typeof createFakePaymentDb>) => {
    const product: Record<string, unknown> = { ...PRODUCT };
    delete product['secretField'];
    db.docs.set('stripeProducts/prod_test_1', product);
    db.docs.set('stripePrices/price_test_1', row('price_test_1').data);
    db.docs.set('stripePrices/price_test_2', row('price_test_2', { unitAmount: 2900 }).data);
    db.docs.set('stripePrices/price_other', row('price_other', { productId: 'prod_test_2' }).data);
  };

  it('reads the product and the prices of that product only, and writes the display document', async () => {
    const db = createFakePaymentDb();
    seed(db);
    const display = createFirestoreDisplayCatalogue(db);
    await expect(display.refresh('prod_test_1')).resolves.toBe('written');
    const doc = db.docs.get('stripeCatalogueDisplay/prod_test_1');
    expect((doc?.['prices'] as { id: string }[]).map((p) => p.id)).toEqual([
      'price_test_1',
      'price_test_2',
    ]);
    expect(doc?.['name']).toBe('Pro plan');
  });

  it('removes the document when the product is gone, and replaces the whole document on a write', async () => {
    const db = createFakePaymentDb();
    seed(db);
    const display = createFirestoreDisplayCatalogue(db);
    db.docs.set('stripeCatalogueDisplay/prod_test_1', { stale: 'field' });
    await display.refresh('prod_test_1');
    expect(db.docs.get('stripeCatalogueDisplay/prod_test_1')).not.toHaveProperty('stale');
    db.docs.delete('stripeProducts/prod_test_1');
    await expect(display.refresh('prod_test_1')).resolves.toBe('removed');
    expect(db.docs.has('stripeCatalogueDisplay/prod_test_1')).toBe(false);
    await expect(display.refresh('prod_test_2')).resolves.toBe('removed'); // nothing to remove is fine
  });

  it('shows the active price of a product with more than 100 archived prices', async () => {
    const db = createFakePaymentDb();
    const price = {
      productId: 'prod_test_1',
      unitAmount: 5,
      currency: 'gbp',
      type: 'one_time',
    };
    db.docs.set('stripeProducts/prod_test_1', { name: 'N', active: true, deleted: false });
    for (let n = 0; n < 101; n += 1)
      db.docs.set(`stripePrices/price_old_${String(n)}`, { ...price, active: false });
    db.docs.set('stripePrices/price_now', { ...price, active: true });
    await expect(createFirestoreDisplayCatalogue(db).refresh('prod_test_1')).resolves.toBe(
      'written',
    );
    expect(db.docs.get('stripeCatalogueDisplay/prod_test_1')?.['prices']).toMatchObject([
      { id: 'price_now' },
    ]);
  });

  it('uses the collection names it is given, and refuses bad or equal ones and a bad product id', async () => {
    const db = createFakePaymentDb();
    const custom = createFirestoreDisplayCatalogue(db, {
      collection: 'shop',
      productsCollection: 'p',
      pricesCollection: 'q',
    });
    db.docs.set('p/prod_test_1', { name: 'N', active: true, deleted: false });
    db.docs.set('q/price_test_1', {
      productId: 'prod_test_1',
      active: true,
      unitAmount: 5,
      currency: 'gbp',
      type: 'one_time',
    });
    await expect(custom.refresh('prod_test_1')).resolves.toBe('written');
    expect(db.docs.has('shop/prod_test_1')).toBe(true);
    await expect(custom.refresh('no.pe')).rejects.toThrow(TypeError);
    await expect(custom.refresh('prod_a/../b')).rejects.toThrow(TypeError);
    expect(() => createFirestoreDisplayCatalogue(db, { collection: 'a/b' })).toThrow(TypeError);
    expect(() => createFirestoreDisplayCatalogue(db, { collection: 'stripeProducts' })).toThrow(
      TypeError,
    );
    expect(() => createFirestoreDisplayCatalogue({} as never)).toThrow(TypeError);
  });

  it('throws when the write fails', async () => {
    const db = createFakePaymentDb();
    seed(db);
    db.failNextCommit = new Error('firestore down'); // the read transaction commits first and takes it
    await expect(createFirestoreDisplayCatalogue(db).refresh('prod_test_1')).rejects.toThrow();
  });
});
