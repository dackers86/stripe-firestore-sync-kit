import { describe, expect, it } from 'vitest';
import { priceState, productState } from '../src/catalogue/mapping.js';
import type { PriceObject, ProductObject } from '../src/catalogue/types.js';

const product = (over: Partial<ProductObject> = {}): ProductObject => ({
  id: 'prod_fake1',
  name: 'Fake product',
  active: true,
  description: 'A fake description',
  default_price: 'price_fake1',
  livemode: false,
  created: 1_800_000_000,
  ...over,
});
const price = (over: Partial<PriceObject> = {}): PriceObject => ({
  id: 'price_fake1',
  product: 'prod_fake1',
  active: true,
  currency: 'gbp',
  unit_amount: 1200,
  type: 'recurring',
  recurring: { interval: 'month', interval_count: 3 },
  lookup_key: null,
  livemode: false,
  created: 1_800_000_000,
  ...over,
});

describe('productState', () => {
  it('keeps the name, description, default price and creation time', () => {
    expect(productState(product(), 5)).toEqual({
      name: 'Fake product',
      active: true,
      description: 'A fake description',
      defaultPriceId: 'price_fake1',
      created: 1_800_000_000,
      deleted: false,
      observedAt: 5,
    });
  });

  it('turns control characters into spaces, collapses white space and cuts long text', () => {
    const state = productState(
      product({ name: 'A\u0000B\u007fC\n\n D', description: 'x'.repeat(600) }),
      1,
    );
    expect(state.name).toBe('A B C D');
    expect(state.description).toHaveLength(500);
    expect(productState(product({ name: 'n'.repeat(300) }), 1).name).toHaveLength(200);
  });

  it('answers null for a missing or blank description and a default price that is not an id', () => {
    for (const description of [null, '', '   \n ']) {
      expect(productState(product({ description }), 1).description).toBeNull();
    }
    expect(productState(product({ description: 42 as never }), 1).description).toBeNull();
    expect(productState(product({ name: 7 as never }), 1).name).toBe('');
    expect(productState(product({ default_price: null }), 1).defaultPriceId).toBeNull();
    expect(
      productState(product({ default_price: { id: 'price_x' } as never }), 1).defaultPriceId,
    ).toBeNull();
  });
});

describe('priceState', () => {
  it('keeps the amount and the recurring interval', () => {
    expect(priceState(price(), 5)).toMatchObject({
      productId: 'prod_fake1',
      active: true,
      currency: 'gbp',
      unitAmount: 1200,
      type: 'recurring',
      interval: 'month',
      intervalCount: 3,
      observedAt: 5,
    });
  });

  it('answers null for a price with no amount or no recurring interval', () => {
    const state = priceState(price({ unit_amount: null, recurring: null, type: 'one_time' }), 5);
    expect([state.unitAmount, state.interval, state.intervalCount]).toEqual([null, null, null]);
    expect(priceState(price({ unit_amount: '12' as never }), 5).unitAmount).toBeNull();
  });
});
