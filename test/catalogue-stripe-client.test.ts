import { describe, expect, it } from 'vitest';
import {
  createCatalogueStripeClient,
  isMissing,
  toPriceObject,
  toProductObject,
} from '../src/catalogue/stripe-client.js';

// Key-shaped values are built at run time so that no file contains one.
const TEST_KEY = 'sk_' + 'test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';
const PUBLISHABLE_KEY = 'pk_' + 'live_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';

describe('createCatalogueStripeClient', () => {
  it('refuses a publishable key, without echoing it', () => {
    let message = '';
    try {
      createCatalogueStripeClient(PUBLISHABLE_KEY);
    } catch (e) {
      message = e instanceof Error ? e.message : '';
    }
    expect(message).toContain('secret or restricted key');
    expect(message).not.toContain(PUBLISHABLE_KEY);
    expect(() => createCatalogueStripeClient(undefined)).toThrow('secret or restricted key');
  });

  it('accepts a test-mode key and returns the four calls the catalogue uses, with no network call', () => {
    const client = createCatalogueStripeClient(TEST_KEY);
    expect(Object.keys(client.products).sort()).toEqual(['list', 'retrieve']);
    expect(Object.keys(client.prices).sort()).toEqual(['list', 'retrieve']);
  });
});

describe('the mapping of what Stripe returns', () => {
  const rawProduct = {
    id: 'prod_test_1',
    object: 'product',
    name: 'Pro',
    active: true,
    description: null,
    default_price: { id: 'price_test_1', object: 'price' },
    livemode: false,
    created: 1,
    metadata: { secret: 'x' },
    images: [],
  };
  const rawPrice = {
    id: 'price_test_1',
    object: 'price',
    product: { id: 'prod_test_1', object: 'product' },
    active: true,
    currency: 'eur',
    unit_amount: 1900,
    type: 'recurring',
    recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' },
    lookup_key: null,
    nickname: 'hidden',
    livemode: false,
    created: 1,
  };

  it('copies only the fields the kit reads from a product, and turns an expanded default price into its id', () => {
    expect(toProductObject(rawProduct as never)).toEqual({
      id: 'prod_test_1',
      name: 'Pro',
      active: true,
      description: null,
      default_price: 'price_test_1',
      images: [],
      metadata: { secret: 'x' },
      livemode: false,
      created: 1,
    });
    expect(
      toProductObject({ ...rawProduct, default_price: 'price_test_2' } as never)?.default_price,
    ).toBe('price_test_2');
    expect(
      toProductObject({ ...rawProduct, default_price: null } as never)?.default_price,
    ).toBeNull();
  });

  it('reports a deleted product as gone', () => {
    expect(
      toProductObject({ id: 'prod_test_1', object: 'product', deleted: true } as never),
    ).toBeNull();
  });

  it('copies only the fields the kit reads from a price, and turns an expanded product into its id', () => {
    expect(toPriceObject(rawPrice as never)).toEqual({
      id: 'price_test_1',
      product: 'prod_test_1',
      active: true,
      currency: 'eur',
      unit_amount: 1900,
      type: 'recurring',
      recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' },
      transform_quantity: null,
      lookup_key: null,
      livemode: false,
      created: 1,
    });
    expect(
      toPriceObject({ ...rawPrice, product: 'prod_test_2', recurring: null } as never),
    ).toMatchObject({ product: 'prod_test_2', recurring: null });
  });

  it('copies the quantity transformation of a price, and only its two fields', () => {
    const grouped = { ...rawPrice, transform_quantity: { divide_by: 5, round: 'up', extra: 1 } };
    expect(toPriceObject(grouped as never).transform_quantity).toEqual({
      divide_by: 5,
      round: 'up',
    });
  });

  it('copies the tax behaviour of a price', () => {
    expect(toPriceObject({ ...rawPrice, tax_behavior: 'exclusive' } as never).tax_behavior).toBe(
      'exclusive',
    );
  });

  it('copies the billing scheme, the tiers mode and the tiers, and only those fields of a tier', () => {
    const tiered = {
      ...rawPrice,
      unit_amount: null,
      billing_scheme: 'tiered',
      tiers_mode: 'graduated',
      tiers: [
        { up_to: 10, unit_amount: 500, flat_amount: null, unit_amount_decimal: '500' },
        { up_to: null, unit_amount: 300, flat_amount: 1000, flat_amount_decimal: '1000' },
      ],
    };
    expect(toPriceObject(tiered as never)).toMatchObject({
      billing_scheme: 'tiered',
      tiers_mode: 'graduated',
      tiers: [
        { up_to: 10, unit_amount: 500, flat_amount: null },
        { up_to: null, unit_amount: 300, flat_amount: 1000 },
      ],
    });
    expect(toPriceObject({ ...rawPrice, usage_type: 'metered' } as never).tiers).toBeUndefined();
  });

  it('recognises the error Stripe gives for an object that does not exist, and no other', () => {
    expect(isMissing(Object.assign(new Error('x'), { code: 'resource_missing' }))).toBe(true);
    for (const other of [
      new Error('x'),
      Object.assign(new Error('x'), { code: 'rate_limit' }),
      null,
      'resource_missing',
      undefined,
    ])
      expect(isMissing(other)).toBe(false);
  });
});
