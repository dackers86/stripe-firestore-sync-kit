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
      billingScheme: null,
      usageType: null,
      tiersMode: null,
      tiers: null,
      observedAt: 5,
    });
  });

  it('keeps the billing scheme, the usage type, the tiers mode and the tiers so an application can show them', () => {
    const state = priceState(
      price({
        unit_amount: null,
        recurring: { interval: 'month', interval_count: 1, usage_type: 'metered' },
        billing_scheme: 'tiered',
        tiers_mode: 'volume',
        tiers: [
          { up_to: 5, unit_amount: 900, flat_amount: null },
          { up_to: null, unit_amount: 700, flat_amount: 200 },
        ],
      }),
      5,
    );
    expect(state).toMatchObject({
      billingScheme: 'tiered',
      usageType: 'metered',
      tiersMode: 'volume',
      tiers: [
        { upTo: 5, unitAmount: 900, flatAmount: null },
        { upTo: null, unitAmount: 700, flatAmount: 200 },
      ],
    });
  });

  it('keeps a per-unit licensed price as such, and no tiers for a price that has none', () => {
    const state = priceState(
      price({
        recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' },
        billing_scheme: 'per_unit',
        tiers_mode: null,
      }),
      5,
    );
    expect(state).toMatchObject({
      billingScheme: 'per_unit',
      usageType: 'licensed',
      tiersMode: null,
      tiers: null,
    });
  });

  it('answers null for a price with no amount or no recurring interval', () => {
    const state = priceState(price({ unit_amount: null, recurring: null, type: 'one_time' }), 5);
    expect([state.unitAmount, state.interval, state.intervalCount]).toEqual([null, null, null]);
    expect(priceState(price({ unit_amount: '12' as never }), 5).unitAmount).toBeNull();
  });
});
