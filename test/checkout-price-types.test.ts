import { describe, expect, it } from 'vitest';
import { createCatalogueLookup } from '../src/catalogue/lookup.js';
import type { PriceObject } from '../src/catalogue/types.js';
import {
  createCheckoutSession,
  defineCheckoutConfig,
  type CheckoutConfigInput,
} from '../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { assertSupportedPrices, UnsupportedPriceError } from '../src/checkout/price-support.js';
import { createFakeStripe } from './support/fake-stripe.js';

const PAY = 'price_fakePayment1';
const SUB = 'price_fakeSubscription1';
const METERED = 'price_fakeMetered1';
const TIERED = 'price_fakeTiered1';
const OK = 'https://app.example.test/done';
const NO = 'https://app.example.test/back';

function base(extra: Partial<CheckoutConfigInput> = {}): CheckoutConfigInput {
  return {
    stripe: createFakeStripe().client,
    store: createMemoryCustomerStore(),
    prices: { [PAY]: 'payment', [SUB]: 'subscription' },
    successUrls: [OK],
    cancelUrls: [NO],
    ...extra,
  };
}

function setup(extra: Partial<CheckoutConfigInput> = {}) {
  const fake = createFakeStripe();
  return { ...fake, checkout: createCheckoutSession(base({ stripe: fake.client, ...extra })) };
}

describe('Checkout quantity is chosen by the server', () => {
  it('sends a quantity of one for every price unless the configuration says otherwise', async () => {
    const t = setup();
    await t.checkout({ uid: 'user_1', priceId: PAY });
    await t.checkout({ uid: 'user_1', priceId: SUB });
    expect(t.sessionCalls.map((c) => c.line_items)).toEqual([
      [{ price: PAY, quantity: 1 }],
      [{ price: SUB, quantity: 1 }],
    ]);
  });

  it('sends the quantity that the configuration gives for a price, and one for the others', async () => {
    const t = setup({ quantities: { [SUB]: 5 } });
    await t.checkout({ uid: 'user_1', priceId: SUB });
    await t.checkout({ uid: 'user_1', priceId: PAY });
    expect(t.sessionCalls.map((c) => c.line_items)).toEqual([
      [{ price: SUB, quantity: 5 }],
      [{ price: PAY, quantity: 1 }],
    ]);
  });

  it('never reads the quantity from the request', async () => {
    const t = setup({ quantities: { [SUB]: 5 } });
    await t.checkout({ uid: 'user_1', priceId: SUB, quantity: 500 } as never);
    await t.checkout({ uid: 'user_1', priceId: PAY, quantity: 500, line_items: [] } as never);
    expect(t.sessionCalls.map((c) => c.line_items)).toEqual([
      [{ price: SUB, quantity: 5 }],
      [{ price: PAY, quantity: 1 }],
    ]);
  });

  it('applies to a price sold from the catalogue', async () => {
    const t = setup({
      prices: { [PAY]: 'payment' },
      catalogue: { lookup: () => Promise.resolve('subscription' as const) },
      quantities: { price_fromCatalogue: 3 },
    });
    await t.checkout({ uid: 'user_1', priceId: 'price_fromCatalogue' });
    expect(t.sessionCalls[0]?.line_items).toEqual([{ price: 'price_fromCatalogue', quantity: 3 }]);
  });

  it('is checked when the config is defined: whole numbers from 1 to 10000, keyed by price ids', () => {
    for (const quantity of [1, 2, 10_000]) {
      expect(() => defineCheckoutConfig(base({ quantities: { [SUB]: quantity } }))).not.toThrow();
    }
    for (const quantity of [0, -1, 10_001, 1.5, NaN, '2', null]) {
      expect(() =>
        defineCheckoutConfig(base({ quantities: { [SUB]: quantity as never } })),
      ).toThrow(TypeError);
    }
    for (const quantities of [{ 'not a price': 2 }, [2], 'x']) {
      expect(() => defineCheckoutConfig(base({ quantities: quantities as never }))).toThrow(
        TypeError,
      );
    }
  });

  it('is copied, so editing the object passed in later cannot change it', async () => {
    const quantities: Record<string, number> = { [SUB]: 2 };
    const t = setup({ quantities });
    quantities[SUB] = 900;
    await t.checkout({ uid: 'user_1', priceId: SUB });
    expect(t.sessionCalls[0]?.line_items).toEqual([{ price: SUB, quantity: 2 }]);
  });
});

describe('a metered price is not sold from the catalogue', () => {
  const stored = (over: Record<string, unknown>) => ({
    active: true,
    deleted: false,
    productId: 'prod_test_1',
    ...over,
  });
  const catalogue = (prices: Record<string, Record<string, unknown>>) =>
    createCatalogueLookup({
      getPrice: (id) => Promise.resolve(prices[id]),
      getProduct: () => Promise.resolve({ active: true, deleted: false }),
    });

  it('answers unsupported for a metered recurring price, and the mode for licensed and tiered ones', async () => {
    const lookup = catalogue({
      [METERED]: stored({ type: 'recurring', usageType: 'metered', billingScheme: 'per_unit' }),
      [TIERED]: stored({
        type: 'recurring',
        usageType: 'licensed',
        billingScheme: 'tiered',
        tiersMode: 'graduated',
      }),
      [SUB]: stored({ type: 'recurring', usageType: null }),
      [PAY]: stored({ type: 'one_time' }),
    });
    expect(await lookup.lookup(METERED)).toBe('unsupported');
    expect(await lookup.lookup(TIERED)).toBe('subscription');
    expect(await lookup.lookup(SUB)).toBe('subscription');
    expect(await lookup.lookup(PAY)).toBe('payment');
  });

  it('refuses with price_not_supported, before the customer store or Stripe is touched', async () => {
    const t = setup({
      prices: { [PAY]: 'payment' },
      catalogue: catalogue({ [METERED]: stored({ type: 'recurring', usageType: 'metered' }) }),
    });
    expect(await t.checkout({ uid: 'user_1', priceId: METERED })).toEqual({
      ok: false,
      code: 'price_not_supported',
    });
    expect(t.customerCalls).toHaveLength(0);
    expect(t.sessionCalls).toHaveLength(0);
  });

  it('still sells a tiered licensed price from the catalogue, with the quantity of the configuration', async () => {
    const t = setup({
      prices: { [PAY]: 'payment' },
      catalogue: catalogue({
        [TIERED]: stored({ type: 'recurring', usageType: 'licensed', billingScheme: 'tiered' }),
      }),
      quantities: { [TIERED]: 12 },
    });
    expect((await t.checkout({ uid: 'user_1', priceId: TIERED })).ok).toBe(true);
    expect(t.sessionCalls[0]?.line_items).toEqual([{ price: TIERED, quantity: 12 }]);
  });
});

describe('assertSupportedPrices (run by the app, for example at start-up)', () => {
  const object = (over: Partial<PriceObject> = {}): PriceObject => ({
    id: SUB,
    product: 'prod_test_1',
    active: true,
    currency: 'gbp',
    unit_amount: 500,
    type: 'recurring',
    recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' },
    lookup_key: null,
    livemode: false,
    created: 1,
    ...over,
  });
  const client = (prices: Record<string, PriceObject | null>) => ({
    prices: { retrieve: (id: string) => Promise.resolve(prices[id] ?? null) },
  });

  it('accepts one-time, licensed and tiered licensed prices', async () => {
    await expect(
      assertSupportedPrices({
        stripe: client({
          [PAY]: object({ id: PAY, type: 'one_time', recurring: null }),
          [SUB]: object(),
          [TIERED]: object({ id: TIERED, billing_scheme: 'tiered', tiers_mode: 'volume' }),
        }),
        prices: { [PAY]: 'payment', [SUB]: 'subscription', [TIERED]: 'subscription' },
      }),
    ).resolves.toBeUndefined();
  });

  it('refuses a metered price with a fixed code, and says which price', async () => {
    const error = await assertSupportedPrices({
      stripe: client({
        [METERED]: object({
          id: METERED,
          recurring: { interval: 'month', interval_count: 1, usage_type: 'metered' },
        }),
      }),
      prices: { [METERED]: 'subscription' },
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UnsupportedPriceError);
    expect(error).toMatchObject({ code: 'metered_price_not_supported', priceId: METERED });
    expect((error as Error).message).toContain('metered_price_not_supported');
  });

  it('refuses a price that Stripe does not have, and a lookup that fails', async () => {
    await expect(
      assertSupportedPrices({ stripe: client({}), prices: { [SUB]: 'subscription' } }),
    ).rejects.toMatchObject({ code: 'price_not_found', priceId: SUB });
    const failing = { prices: { retrieve: () => Promise.reject(new Error('network down')) } };
    await expect(
      assertSupportedPrices({ stripe: failing, prices: { [SUB]: 'subscription' } }),
    ).rejects.toThrow('network down');
  });

  it('refuses a live-mode price', async () => {
    await expect(
      assertSupportedPrices({
        stripe: client({ [SUB]: object({ livemode: true }) }),
        prices: { [SUB]: 'subscription' },
      }),
    ).rejects.toMatchObject({ code: 'live_price_refused', priceId: SUB });
  });

  it('refuses an archived price and says which price', async () => {
    await expect(
      assertSupportedPrices({
        stripe: client({ [SUB]: object({ active: false }) }),
        prices: { [SUB]: 'subscription' },
      }),
    ).rejects.toMatchObject({ code: 'price_inactive', priceId: SUB });
  });

  it('refuses a price whose product is archived or gone, when the client can read products', async () => {
    const withProducts = (product: { active: boolean } | null) => ({
      ...client({ [SUB]: object() }),
      products: { retrieve: () => Promise.resolve(product) },
    });
    for (const product of [{ active: false }, null]) {
      await expect(
        assertSupportedPrices({
          stripe: withProducts(product),
          prices: { [SUB]: 'subscription' },
        }),
      ).rejects.toMatchObject({ code: 'product_inactive', priceId: SUB });
    }
    await expect(
      assertSupportedPrices({
        stripe: withProducts({ active: true }),
        prices: { [SUB]: 'subscription' },
      }),
    ).resolves.toBeUndefined();
  });

  it('refuses a price of the other type than its allowlist entry', async () => {
    const stripe = client({
      [PAY]: object({ id: PAY, type: 'one_time', recurring: null }),
      [SUB]: object(),
    });
    await expect(
      assertSupportedPrices({ stripe, prices: { [PAY]: 'subscription' } }),
    ).rejects.toMatchObject({ code: 'price_type_mismatch', priceId: PAY });
    await expect(
      assertSupportedPrices({ stripe, prices: { [SUB]: 'payment' } }),
    ).rejects.toMatchObject({ code: 'price_type_mismatch', priceId: SUB });
  });
});
