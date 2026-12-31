import { describe, expect, it } from 'vitest';
import { createFirestoreDisplayCatalogue } from '../src/catalogue/display.js';
import {
  refreshDisplayCatalogue,
  type DisplayRefreshStripe,
} from '../src/catalogue/refresh-display.js';
import type { PriceObject, ProductObject } from '../src/catalogue/types.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';

const DISPLAY = 'stripeCatalogueDisplay';
const product = (id: string, over: Partial<ProductObject> = {}): ProductObject => ({
  id,
  name: `Name ${id}`,
  active: true,
  description: null,
  default_price: null,
  images: [],
  livemode: false,
  created: 1,
  ...over,
});
const price = (id: string, productId: string, over: Partial<PriceObject> = {}): PriceObject => ({
  id,
  product: productId,
  active: true,
  currency: 'eur',
  unit_amount: 1900,
  type: 'one_time',
  recurring: null,
  lookup_key: null,
  livemode: false,
  created: 1,
  ...over,
});

function setup(ids: string[]) {
  const db = createFakePaymentDb();
  const display = createFirestoreDisplayCatalogue(db);
  const products = new Map<string, ProductObject | null>();
  const prices = new Map<string, PriceObject[]>();
  for (const id of ids) {
    products.set(id, product(id));
    prices.set(id, [price(`price_${id}`, id)]);
    db.docs.set(`${DISPLAY}/${id}`, {
      name: `Name ${id}`,
      description: null,
      images: [],
      defaultPriceId: null,
      prices: [
        {
          id: `price_${id}`,
          amount: 1900,
          currency: 'eur',
          taxBehavior: null,
          type: 'one_time',
          interval: null,
          intervalCount: null,
        },
      ],
    });
  }
  const calls = { retrieve: 0, list: 0 };
  const stripe: DisplayRefreshStripe = {
    products: {
      retrieve: (id) => {
        calls.retrieve += 1;
        return Promise.resolve(products.get(id) ?? null);
      },
    },
    prices: {
      list: (params) => {
        calls.list += 1;
        expect(params).toMatchObject({ active: true, limit: 100 });
        return Promise.resolve({ data: prices.get(params.product) ?? [], has_more: false });
      },
    },
  };
  return { db, display, stripe, products, prices, calls };
}

describe('refreshDisplayCatalogue', () => {
  it('changes nothing when the display already matches Stripe, and a second run changes nothing either', async () => {
    const s = setup(['prod_a', 'prod_b']);
    const first = await refreshDisplayCatalogue({ stripe: s.stripe, display: s.display });
    expect(first).toMatchObject({ checked: 2, unchanged: 2, written: 0, removed: 0, failed: 0 });
    expect(first.nextCursor).toBeUndefined();
    expect(await refreshDisplayCatalogue({ stripe: s.stripe, display: s.display })).toMatchObject({
      unchanged: 2,
    });
  });

  it('leaves a price that charges per group of units out of the display', async () => {
    const s = setup(['prod_a']);
    s.prices.set('prod_a', [
      price('price_prod_a', 'prod_a'),
      price('price_grouped', 'prod_a', { transform_quantity: { divide_by: 5, round: 'up' } }),
    ]);
    await refreshDisplayCatalogue({ stripe: s.stripe, display: s.display });
    const doc = s.db.docs.get(`${DISPLAY}/prod_a`) as { prices: { id: string }[] };
    expect(doc.prices.map((p) => p.id)).toEqual(['price_prod_a']);
  });

  it('keeps the listed metadata when it rewrites a document', async () => {
    const s = setup(['prod_a']);
    s.products.set('prod_a', product('prod_a', { metadata: { order: '1', other: 'no' } }));
    const display = createFirestoreDisplayCatalogue(s.db, { publicMetadataKeys: ['order'] });
    expect(await refreshDisplayCatalogue({ stripe: s.stripe, display })).toMatchObject({
      written: 1,
    });
    expect(s.db.docs.get(`${DISPLAY}/prod_a`)).toMatchObject({ metadata: { order: '1' } });
    expect(JSON.stringify(s.db.docs.get(`${DISPLAY}/prod_a`))).not.toContain('other');
  });

  it('removes the display document of an archived product', async () => {
    const s = setup(['prod_a', 'prod_b', 'prod_c']);
    s.products.set('prod_a', product('prod_a', { active: false }));
    const result = await refreshDisplayCatalogue({ stripe: s.stripe, display: s.display });
    expect(result).toMatchObject({ checked: 3, removed: 1, unchanged: 2 });
    expect([...s.db.docs.keys()]).toEqual([`${DISPLAY}/prod_b`, `${DISPLAY}/prod_c`]);
  });

  it('keeps the document of a product Stripe does not know and returns its id, even for a whole batch', async () => {
    const s = setup(['prod_a', 'prod_b']);
    s.products.set('prod_a', null);
    s.products.set('prod_b', null);
    const result = await refreshDisplayCatalogue({ stripe: s.stripe, display: s.display });
    expect(result).toMatchObject({ checked: 2, removed: 0, failed: 0, gone: ['prod_a', 'prod_b'] });
    expect(s.db.docs.size).toBe(2);
  });

  it.each([
    ['a test key and a live product', undefined, true],
    ['a live key and a test product', 'live', false],
  ])('neither publishes nor removes for %s', async (_name, mode, livemode) => {
    const s = setup(['prod_a', 'prod_b']);
    s.products.set('prod_a', product('prod_a', { livemode, name: 'Other mode' }));
    s.products.set('prod_b', product('prod_b', { livemode, active: false }));
    const before = JSON.stringify([...s.db.docs]);
    const stripe = { ...s.stripe, ...(mode === undefined ? {} : { mode }) };
    const result = await refreshDisplayCatalogue({ stripe, display: s.display });
    expect(result).toMatchObject({ checked: 2, skipped: 2, written: 0, removed: 0, failed: 0 });
    expect(JSON.stringify([...s.db.docs])).toBe(before);
    expect(s.calls.list).toBe(0);
  });

  it('publishes live objects for a client of a live key', async () => {
    const s = setup(['prod_a']);
    s.products.set('prod_a', product('prod_a', { livemode: true, name: 'New name' }));
    s.prices.set('prod_a', [price('price_prod_a', 'prod_a', { livemode: true })]);
    const stripe = { ...s.stripe, mode: 'live' };
    const result = await refreshDisplayCatalogue({ stripe, display: s.display });
    expect(result).toMatchObject({ written: 1, skipped: 0 });
  });

  it('leaves out a price of the other mode and counts it', async () => {
    const s = setup(['prod_a']);
    s.prices.set('prod_a', [
      price('price_prod_a', 'prod_a'),
      price('price_other', 'prod_a', { livemode: true, unit_amount: 1 }),
    ]);
    const result = await refreshDisplayCatalogue({ stripe: s.stripe, display: s.display });
    expect(result).toMatchObject({ unchanged: 1, skipped: 1 });
  });

  it('keeps the document when the only showable prices are of the other mode', async () => {
    const s = setup(['prod_a']);
    s.prices.set('prod_a', [price('price_prod_a', 'prod_a', { livemode: true })]);
    const result = await refreshDisplayCatalogue({ stripe: s.stripe, display: s.display });
    expect(result).toMatchObject({ removed: 0, skipped: 1 });
    expect(s.db.docs.has(`${DISPLAY}/prod_a`)).toBe(true);
  });

  it('rewrites a document whose price changed, and removes one that has no showable price left', async () => {
    const s = setup(['prod_a', 'prod_b']);
    s.prices.set('prod_a', [
      price('price_prod_a', 'prod_a', { unit_amount: 2900 }),
      price('price_new', 'prod_a', { unit_amount: 500 }),
    ]);
    s.prices.set('prod_b', [price('price_prod_b', 'prod_b', { active: false })]);
    const result = await refreshDisplayCatalogue({ stripe: s.stripe, display: s.display });
    expect(result).toMatchObject({ written: 1, removed: 1 });
    const doc = s.db.docs.get(`${DISPLAY}/prod_a`) as { prices: { id: string; amount: number }[] };
    expect(doc.prices.map((p) => [p.id, p.amount])).toEqual([
      ['price_new', 500],
      ['price_prod_a', 2900],
    ]);
    expect(s.db.docs.has(`${DISPLAY}/prod_b`)).toBe(false);
  });

  it('checks at most maxProducts and returns a cursor, and the next call continues from it until the end', async () => {
    const ids = ['prod_a', 'prod_b', 'prod_c', 'prod_d', 'prod_e'];
    const s = setup(ids);
    const one = await refreshDisplayCatalogue({
      stripe: s.stripe,
      display: s.display,
      maxProducts: 2,
    });
    expect(one).toMatchObject({ checked: 2, nextCursor: 'prod_b' });
    expect(s.calls.retrieve).toBe(2);
    const two = await refreshDisplayCatalogue({
      stripe: s.stripe,
      display: s.display,
      maxProducts: 2,
      after: one.nextCursor,
    });
    expect(two).toMatchObject({ checked: 2, nextCursor: 'prod_d' });
    const three = await refreshDisplayCatalogue({
      stripe: s.stripe,
      display: s.display,
      maxProducts: 2,
      after: two.nextCursor,
    });
    expect(three.checked).toBe(1);
    expect(three.nextCursor).toBeUndefined();
    expect(s.calls.retrieve).toBe(5);
  });

  it('does nothing, and calls Stripe not at all, when the display collection is empty', async () => {
    const s = setup([]);
    expect(await refreshDisplayCatalogue({ stripe: s.stripe, display: s.display })).toEqual({
      checked: 0,
      written: 0,
      removed: 0,
      unchanged: 0,
      failed: 0,
      skipped: 0,
      gone: [],
      nextCursor: undefined,
    });
    expect(s.calls).toEqual({ retrieve: 0, list: 0 });
  });

  it('counts a product that Stripe fails on, leaves its document alone, and goes on with the rest', async () => {
    const s = setup(['prod_a', 'prod_b']);
    s.products.set('prod_b', product('prod_b', { active: false }));
    const real = (id: string) => s.stripe.products.retrieve(id);
    const stripe: DisplayRefreshStripe = {
      ...s.stripe,
      products: {
        retrieve: (id) =>
          id === 'prod_a' ? Promise.reject(new Error('rate limited sk_test_secret')) : real(id),
      },
    };
    const result = await refreshDisplayCatalogue({ stripe, display: s.display });
    expect(result).toMatchObject({ checked: 2, failed: 1, removed: 1 });
    expect(JSON.stringify(result)).not.toContain('sk_test');
    expect(s.db.docs.has(`${DISPLAY}/prod_a`)).toBe(true);
  });

  it('leaves the private catalogue alone: it reads and writes only the display collection', async () => {
    const s = setup(['prod_a']);
    s.db.docs.set('stripeProducts/prod_a', { name: 'private', active: true });
    s.products.set('prod_a', product('prod_a', { active: false }));
    await refreshDisplayCatalogue({ stripe: s.stripe, display: s.display });
    expect(s.db.docs.get('stripeProducts/prod_a')).toEqual({ name: 'private', active: true });
  });

  it('refuses a bad maxProducts or cursor before it calls anything', async () => {
    const s = setup(['prod_a']);
    for (const maxProducts of [0, 101, 1.5, Number.NaN])
      await expect(
        refreshDisplayCatalogue({ stripe: s.stripe, display: s.display, maxProducts }),
        String(maxProducts),
      ).rejects.toThrow('maxProducts');
    await expect(
      refreshDisplayCatalogue({ stripe: s.stripe, display: s.display, after: 'no.pe' }),
    ).rejects.toThrow('product id');
    await expect(
      refreshDisplayCatalogue({ stripe: undefined as never, display: s.display }),
    ).rejects.toThrow('stripe');
    expect(s.calls).toEqual({ retrieve: 0, list: 0 });
  });

  it('never shows a tiered or metered price, as the live handlers do', async () => {
    const s = setup(['prod_a']);
    s.prices.set('prod_a', [
      price('price_t', 'prod_a', { billing_scheme: 'tiered', unit_amount: null }),
      price('price_m', 'prod_a', {
        type: 'recurring',
        recurring: { interval: 'month', interval_count: 1, usage_type: 'metered' },
      }),
    ]);
    const result = await refreshDisplayCatalogue({ stripe: s.stripe, display: s.display });
    expect(result.removed).toBe(1);
  });
});
