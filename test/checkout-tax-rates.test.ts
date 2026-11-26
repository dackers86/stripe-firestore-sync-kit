import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createCheckoutSession,
  defineCheckoutConfig,
  type CheckoutConfigInput,
  type CheckoutLogEntry,
} from '../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createStripeClient } from '../src/checkout/stripe-client.js';
import { createFakeStripe } from './support/fake-stripe.js';
import { resetSdk, sdk } from './support/fake-stripe-sdk.js';

vi.mock('stripe', async () => ({
  default: (await import('./support/fake-stripe-sdk.js')).FakeStripe,
}));

// Key-shaped values are built at run time so that no file contains one.
const TEST_KEY = 'sk_' + 'test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';
const PAY = 'price_fakePayment1';
const SUB = 'price_fakeSubscription1';
const RATES = ['txr_fakeStandard1', 'txr_fakeLocal2'];

function config(extra: Partial<CheckoutConfigInput> = {}): CheckoutConfigInput {
  return {
    stripe: createFakeStripe().client,
    store: createMemoryCustomerStore(),
    prices: { [PAY]: 'payment', [SUB]: 'subscription' },
    successUrls: ['https://app.example.test/done'],
    cancelUrls: ['https://app.example.test/back'],
    ...extra,
  };
}

function setup(extra: Partial<CheckoutConfigInput> = {}) {
  const fake = createFakeStripe();
  const store = createMemoryCustomerStore();
  const logs: CheckoutLogEntry[] = [];
  const checkout = createCheckoutSession(
    config({ stripe: fake.client, store, log: (e) => logs.push(e), ...extra }),
  );
  return { ...fake, store, logs, checkout };
}

beforeEach(resetSdk);

describe('tax rates from the server configuration', () => {
  it('are sent on the line item of a payment price and of a subscription price, each with its own', async () => {
    const t = setup({ taxRates: { [PAY]: RATES, [SUB]: ['txr_fakeStandard1'] } });
    await t.checkout({ uid: 'user_1', priceId: PAY });
    await t.checkout({ uid: 'user_1', priceId: SUB });
    expect(t.sessionCalls.map((call) => call.line_items)).toEqual([
      [{ price: PAY, quantity: 1, tax_rates: RATES }],
      [{ price: SUB, quantity: 1, tax_rates: ['txr_fakeStandard1'] }],
    ]);
  });

  it('are absent for a price that has none, and by default', async () => {
    const some = setup({ taxRates: { [PAY]: RATES } });
    await some.checkout({ uid: 'user_1', priceId: SUB });
    const none = setup();
    await none.checkout({ uid: 'user_1', priceId: PAY });
    for (const call of [...some.sessionCalls, ...none.sessionCalls]) {
      expect(call.line_items[0]).not.toHaveProperty('tax_rates');
    }
  });

  it('apply to a price sold from the catalogue too', async () => {
    const t = setup({
      prices: {},
      catalogue: { lookup: () => Promise.resolve('payment' as const) },
      taxRates: { price_fromCatalogue1: RATES },
    });
    await t.checkout({ uid: 'user_1', priceId: 'price_fromCatalogue1' });
    expect(t.sessionCalls[0]?.line_items[0]?.tax_rates).toEqual(RATES);
  });

  it('are copied when the config is defined, so editing the list passed in later changes nothing', async () => {
    const rates = [...RATES];
    const t = setup({ taxRates: { [PAY]: rates } });
    rates.push('txr_addedLater');
    await t.checkout({ uid: 'user_1', priceId: PAY });
    expect(t.sessionCalls[0]?.line_items[0]?.tax_rates).toEqual(RATES);
  });

  it('are passed on by the client that calls Stripe', async () => {
    const create = vi.fn().mockResolvedValue({
      id: 'cs_test_fake1',
      url: 'https://checkout.stripe.com/c/pay/cs_test_fake1',
      livemode: false,
    });
    sdk.resources['customers'] = { create: vi.fn().mockResolvedValue({ id: 'cus_fake1' }) };
    sdk.resources['checkout'] = { sessions: { create } };
    const checkout = createCheckoutSession(
      config({ stripe: createStripeClient(TEST_KEY), taxRates: { [PAY]: RATES } }),
    );
    await checkout({ uid: 'user_1', priceId: PAY });
    expect(create.mock.calls[0]?.[0]).toMatchObject({
      line_items: [{ price: PAY, quantity: 1, tax_rates: RATES }],
    });
  });
});

describe('a tax rate in the request is refused', () => {
  for (const field of ['taxRates', 'tax_rates', 'taxRate', 'tax_rate']) {
    it(`refuses a request with ${field}, before the customer store or Stripe is touched`, async () => {
      const t = setup({ taxRates: { [PAY]: RATES } });
      for (const value of [['txr_fromCaller1'], 'txr_fromCaller1', [], null]) {
        expect(await t.checkout({ uid: 'user_1', priceId: PAY, [field]: value })).toEqual({
          ok: false,
          code: 'invalid_request',
        });
      }
      expect(t.sessionCalls).toEqual([]);
      expect(t.customerCalls).toEqual([]);
      expect(await t.store.get('user_1')).toBeUndefined();
      expect(new Set(t.logs.map((l) => l.code))).toEqual(new Set(['invalid_request']));
    });
  }
});

describe('tax rates are checked when the config is defined', () => {
  const refused = (extra: Record<string, unknown>) => () => defineCheckoutConfig(config(extra));

  it('accepts price ids mapped to 1 to 10 tax rate ids', () => {
    expect(refused({ taxRates: { [PAY]: ['txr_a1'] } })).not.toThrow();
    expect(
      refused({ taxRates: { [PAY]: Array.from({ length: 10 }, (_, i) => `txr_a${String(i)}`) } }),
    ).not.toThrow();
  });

  it('refuses anything else', () => {
    for (const taxRates of [
      null,
      'txr_a1',
      [],
      { notAPrice: ['txr_a1'] },
      { [PAY]: [] },
      { [PAY]: 'txr_a1' },
      { [PAY]: ['price_a1'] },
      { [PAY]: ['txr_'] },
      { [PAY]: [1] },
      { [PAY]: Array.from({ length: 11 }, (_, i) => `txr_a${String(i)}`) },
    ]) {
      expect(refused({ taxRates }), JSON.stringify(taxRates)).toThrow(TypeError);
    }
  });

  it('refuses tax rates on a price that also has automatic tax: Stripe refuses the two together', () => {
    expect(
      refused({ taxRates: { [PAY]: ['txr_a1'] }, options: { [PAY]: { automaticTax: true } } }),
    ).toThrow(TypeError);
    expect(
      refused({ taxRates: { [PAY]: ['txr_a1'] }, options: { [SUB]: { automaticTax: true } } }),
    ).not.toThrow();
    expect(
      refused({ taxRates: { [PAY]: ['txr_a1'] }, options: { [PAY]: { automaticTax: false } } }),
    ).not.toThrow();
  });
});
