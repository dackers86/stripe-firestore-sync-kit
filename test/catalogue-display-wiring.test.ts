import { describe, expect, it } from 'vitest';
import { createFirestoreDisplayCatalogue } from '../src/catalogue/display.js';
import { createCatalogueHandlers } from '../src/catalogue/handlers.js';
import { createFirestoreCatalogueStore } from '../src/catalogue/firestore-catalogue-store.js';
import { syncCatalogue } from '../src/catalogue/sync.js';
import type { CatalogueStripeClient, PriceObject, ProductObject } from '../src/catalogue/types.js';
import type { EventHandler } from '../src/webhook/handler.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';

const product = (over: Partial<ProductObject> = {}): ProductObject => ({
  id: 'prod_test_1',
  name: 'Pro plan',
  active: true,
  description: 'All features',
  default_price: 'price_test_1',
  images: ['https://files.example.test/pro.png'],
  livemode: false,
  created: 1,
  ...over,
});
const price = (over: Partial<PriceObject> = {}): PriceObject => ({
  id: 'price_test_1',
  product: 'prod_test_1',
  active: true,
  currency: 'eur',
  unit_amount: 1900,
  type: 'recurring',
  recurring: { interval: 'month', interval_count: 1 },
  lookup_key: null,
  livemode: false,
  created: 1,
  ...over,
});

/** Calls the handler for an event type with an event that names the object. */
function fire(handlers: Record<string, EventHandler>, type: string, id: string) {
  const handler = handlers[type];
  if (handler === undefined) throw new Error(`no handler for ${type}`);
  return handler({ id: 'evt_test_1', type, livemode: false, data: { object: { id } } });
}

function setup() {
  const db = createFakePaymentDb();
  const display = createFirestoreDisplayCatalogue(db);
  const catalogue = createFirestoreCatalogueStore(db);
  const live = { product: product() as ProductObject | null, price: price() as PriceObject | null };
  const stripe: CatalogueStripeClient = {
    products: { retrieve: () => Promise.resolve(live.product) },
    prices: { retrieve: () => Promise.resolve(live.price) },
  };
  const handlers = createCatalogueHandlers({ stripe, catalogue, display, now: () => 10 });
  const send = (type: string, id: string) => fire(handlers, type, id);
  return { db, display, catalogue, live, send, handlers };
}
const DOC = 'stripeCatalogueDisplay/prod_test_1';

describe('createFirestoreDisplayCatalogue', () => {
  it('writes the display document after a product and a price event, and holds nothing else', async () => {
    const t = setup();
    await t.send('product.created', 'prod_test_1');
    expect(t.db.docs.has(DOC)).toBe(false); // a product with no price has no document
    await t.send('price.created', 'price_test_1');
    expect(t.db.docs.get(DOC)).toEqual({
      name: 'Pro plan',
      description: 'All features',
      images: ['https://files.example.test/pro.png'],
      defaultPriceId: 'price_test_1',
      prices: [
        {
          id: 'price_test_1',
          amount: 1900,
          currency: 'eur',
          taxBehavior: null,
          type: 'recurring',
          interval: 'month',
          intervalCount: 1,
        },
      ],
    });
    expect([...t.db.docs.keys()].sort()).toEqual([
      DOC,
      'stripePrices/price_test_1',
      'stripeProducts/prod_test_1',
    ]);
  });

  it('removes the document when the product is archived, deleted, or its last price is archived or deleted', async () => {
    const t = setup();
    await t.send('product.created', 'prod_test_1');
    await t.send('price.created', 'price_test_1');
    t.live.price = price({ active: false });
    await t.send('price.updated', 'price_test_1');
    expect(t.db.docs.has(DOC)).toBe(false);
    t.live.price = price();
    await t.send('price.updated', 'price_test_1');
    expect(t.db.docs.has(DOC)).toBe(true);
    t.live.price = null; // Stripe no longer has it: a tombstone, which keeps the product id it had
    await t.send('price.deleted', 'price_test_1');
    expect(t.db.docs.has(DOC)).toBe(false);
    t.live.price = price();
    await t.send('price.updated', 'price_test_1'); // a deleted price never comes back
    expect(t.db.docs.has(DOC)).toBe(false);

    const u = setup();
    await u.send('product.created', 'prod_test_1');
    await u.send('price.created', 'price_test_1');
    u.live.product = product({ active: false });
    await u.send('product.updated', 'prod_test_1');
    expect(u.db.docs.has(DOC)).toBe(false);
    u.live.product = null;
    await u.send('product.deleted', 'prod_test_1');
    expect(u.db.docs.has(DOC)).toBe(false);
  });

  it('does not bring an archived product back when its archive event was missed and a price event comes', async () => {
    const t = setup();
    await t.send('product.created', 'prod_test_1');
    await t.send('price.created', 'price_test_1');
    expect(t.db.docs.has(DOC)).toBe(true);
    t.live.product = product({ active: false }); // archived at Stripe; the event never reached the kit
    t.live.price = price({ unit_amount: 2900 });
    await t.send('price.updated', 'price_test_1');
    expect(t.db.docs.has(DOC)).toBe(false);
    expect(t.db.docs.get('stripeProducts/prod_test_1')?.['active']).toBe(false);
  });

  it('shows the new name after an update, replacing the whole document', async () => {
    const t = setup();
    await t.send('product.created', 'prod_test_1');
    await t.send('price.created', 'price_test_1');
    t.db.docs.set(DOC, { ...t.db.docs.get(DOC), extra: 'stale field' });
    t.live.product = product({ name: 'Pro plan v2' });
    await t.send('product.updated', 'prod_test_1');
    expect(t.db.docs.get(DOC)?.['name']).toBe('Pro plan v2');
    expect(t.db.docs.get(DOC)).not.toHaveProperty('extra');
  });

  it('is off unless passed: handlers without it write no display document', async () => {
    const t = setup();
    const plain = createCatalogueHandlers({
      stripe: {
        products: { retrieve: () => Promise.resolve(product()) },
        prices: { retrieve: () => Promise.resolve(price()) },
      },
      catalogue: t.catalogue,
      now: () => 10,
    });
    await fire(plain, 'product.created', 'prod_test_1');
    await fire(plain, 'price.created', 'price_test_1');
    expect([...t.db.docs.keys()].some((k) => k.startsWith('stripeCatalogueDisplay/'))).toBe(false);
  });

  it('a failure to refresh throws, so the webhook retries the event', async () => {
    const t = setup();
    t.db.failNextCommit = new Error('firestore down');
    await expect(t.send('product.created', 'prod_test_1')).rejects.toThrow();
  });
});

describe('public metadata through the handlers', () => {
  it('keeps only the listed keys, and drops one that Stripe no longer has', async () => {
    const db = createFakePaymentDb();
    const display = createFirestoreDisplayCatalogue(db, { publicMetadataKeys: ['order', 'trial'] });
    const catalogue = createFirestoreCatalogueStore(db);
    let metadata: Record<string, string> = { order: '1', trial: '14', internal: 'private' };
    const stripe: CatalogueStripeClient = {
      products: { retrieve: () => Promise.resolve({ ...product(), metadata }) },
      prices: { retrieve: () => Promise.resolve(price()) },
    };
    const handlers = createCatalogueHandlers({ stripe, catalogue, display, now: () => 10 });
    await fire(handlers, 'product.created', 'prod_test_1');
    await fire(handlers, 'price.created', 'price_test_1');
    expect(db.docs.get(DOC)).toMatchObject({ metadata: { order: '1', trial: '14' } });
    expect(JSON.stringify([...db.docs.values()])).not.toContain('private');

    metadata = { order: '2' };
    await fire(handlers, 'product.updated', 'prod_test_1');
    expect((db.docs.get(DOC) as { metadata: unknown }).metadata).toEqual({ order: '2' });
  });
});

describe('syncCatalogue with a display', () => {
  it('refreshes each product it wrote and each product of a price it wrote, once', async () => {
    const db = createFakePaymentDb();
    const refreshed: string[] = [];
    const page = <T>(data: T[]) => Promise.resolve({ data, has_more: false });
    const products = [product(), product({ id: 'prod_test_2' })];
    const prices = [
      price(),
      price({ id: 'price_test_2' }),
      price({ id: 'price_test_3', product: 'prod_test_9' }),
    ];
    await syncCatalogue({
      stripe: {
        products: {
          list: () => page(products),
          retrieve: (id) => Promise.resolve(products.find((x) => x.id === id) ?? null),
        },
        prices: {
          list: () => page(prices),
          retrieve: (id) => Promise.resolve(prices.find((x) => x.id === id) ?? null),
        },
      },
      catalogue: createFirestoreCatalogueStore(db),
      display: { refresh: (id) => (refreshed.push(id), Promise.resolve('removed' as const)) },
      now: () => 10,
    });
    expect(refreshed.sort()).toEqual(['prod_test_1', 'prod_test_2', 'prod_test_9']);
  });

  it('writes the display documents end to end', async () => {
    const db = createFakePaymentDb();
    const page = <T>(data: T[]) => Promise.resolve({ data, has_more: false });
    await syncCatalogue({
      stripe: {
        products: { list: () => page([product()]), retrieve: () => Promise.resolve(product()) },
        prices: { list: () => page([price()]), retrieve: () => Promise.resolve(price()) },
      },
      catalogue: createFirestoreCatalogueStore(db),
      display: createFirestoreDisplayCatalogue(db),
      now: () => 10,
    });
    expect(db.docs.get(DOC)?.['name']).toBe('Pro plan');
  });
});

describe('syncCatalogue and a product archived without an event', () => {
  it('writes no display document for the active prices of an archived product', async () => {
    const t = setup();
    await t.send('product.created', 'prod_test_1');
    await t.send('price.created', 'price_test_1');
    t.live.product = product({ active: false }); // the event for this never arrived
    const page = <T>(data: T[]) => Promise.resolve({ data, has_more: false });
    await syncCatalogue({
      stripe: {
        products: { list: () => page([]), retrieve: () => Promise.resolve(t.live.product) },
        prices: { list: () => page([price()]), retrieve: () => Promise.resolve(price()) },
      },
      catalogue: t.catalogue,
      display: t.display,
      now: () => 20,
    });
    expect(t.db.docs.has(DOC)).toBe(false);
    expect(t.db.docs.get('stripeProducts/prod_test_1')?.['active']).toBe(false);
  });
});
