import { describe, expect, it } from 'vitest';
import {
  createCheckoutSession,
  defineCheckoutConfig,
  type CheckoutConfigInput,
} from '../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createFakeStripe } from './support/fake-stripe.js';

const PAY = 'price_fakePayment1';
const SUB = 'price_fakeSubscription1';
const OTHER = 'price_fakeOther1';
const OK = 'https://app.example.test/done';
const NO = 'https://app.example.test/back';

function base(extra: Partial<CheckoutConfigInput> = {}): CheckoutConfigInput {
  return {
    stripe: createFakeStripe().client,
    store: createMemoryCustomerStore(),
    prices: { [PAY]: 'payment', [SUB]: 'subscription', [OTHER]: 'payment' },
    successUrls: [OK],
    cancelUrls: [NO],
    ...extra,
  };
}

function setup(extra: Partial<CheckoutConfigInput> = {}) {
  const fake = createFakeStripe();
  return { ...fake, checkout: createCheckoutSession(base({ stripe: fake.client, ...extra })) };
}

const KEYS = [
  'customer_creation',
  'automatic_tax',
  'allow_promotion_codes',
  'billing_address_collection',
  'customer_update',
];
const sent = (call: object | undefined) =>
  Object.fromEntries(Object.entries(call ?? {}).filter(([k]) => KEYS.includes(k)));

describe('Checkout options per price', () => {
  it('sends none of them by default, for any price', async () => {
    const t = setup();
    for (const priceId of [PAY, SUB, OTHER]) await t.checkout({ uid: 'user_1', priceId });
    expect(t.sessionCalls.map(sent)).toEqual([{}, {}, {}]);
  });

  it('sends customer_creation for a payment price that sets it', async () => {
    const t = setup({ options: { [PAY]: { customerCreation: 'always' } } });
    await t.checkout({ uid: 'user_1', priceId: PAY });
    await t.checkout({ uid: 'user_1', priceId: 'price_fakeOther1' });
    expect(sent(t.sessionCalls[0])).toEqual({ customer_creation: 'always' });
    expect(sent(t.sessionCalls[1])).toEqual({});
  });

  it("accepts customer_creation 'if_required'", async () => {
    const t = setup({ options: { [PAY]: { customerCreation: 'if_required' } } });
    await t.checkout({ uid: 'user_1', priceId: PAY });
    expect(sent(t.sessionCalls[0])).toEqual({ customer_creation: 'if_required' });
  });

  it('sends automatic_tax alone, with no customer_update, when the price turns it on', async () => {
    const t = setup({ options: { [SUB]: { automaticTax: true } } });
    await t.checkout({ uid: 'user_1', priceId: SUB });
    expect(sent(t.sessionCalls[0])).toEqual({ automatic_tax: { enabled: true } });
  });

  it('sends customer_update with address auto only for saveAddressToCustomer, alone or with automaticTax', async () => {
    const alone = setup({ options: { [PAY]: { saveAddressToCustomer: true } } });
    await alone.checkout({ uid: 'user_1', priceId: PAY });
    expect(sent(alone.sessionCalls[0])).toEqual({ customer_update: { address: 'auto' } });
    const both = setup({ options: { [PAY]: { saveAddressToCustomer: true, automaticTax: true } } });
    await both.checkout({ uid: 'user_1', priceId: PAY });
    expect(sent(both.sessionCalls[0])).toEqual({
      automatic_tax: { enabled: true },
      customer_update: { address: 'auto' },
    });
    const off = setup({ options: { [PAY]: { saveAddressToCustomer: false } } });
    await off.checkout({ uid: 'user_1', priceId: PAY });
    expect(sent(off.sessionCalls[0])).toEqual({});
  });

  it('sends allow_promotion_codes when the price turns it on', async () => {
    const t = setup({ options: { [PAY]: { allowPromotionCodes: true } } });
    await t.checkout({ uid: 'user_1', priceId: PAY });
    expect(sent(t.sessionCalls[0])).toEqual({ allow_promotion_codes: true });
  });

  it('sends billing_address_collection for each allowed value', async () => {
    for (const value of ['auto', 'required'] as const) {
      const t = setup({ options: { [PAY]: { billingAddressCollection: value } } });
      await t.checkout({ uid: 'user_1', priceId: PAY });
      expect(sent(t.sessionCalls[0])).toEqual({ billing_address_collection: value });
    }
  });

  it('sends several options together, each only for its own price', async () => {
    const t = setup({
      options: {
        [PAY]: {
          automaticTax: true,
          saveAddressToCustomer: true,
          allowPromotionCodes: true,
          billingAddressCollection: 'required',
          customerCreation: 'always',
        },
        [SUB]: { allowPromotionCodes: true },
      },
    });
    await t.checkout({ uid: 'user_1', priceId: PAY });
    await t.checkout({ uid: 'user_1', priceId: SUB });
    await t.checkout({ uid: 'user_1', priceId: OTHER });
    expect(sent(t.sessionCalls[0])).toEqual({
      customer_creation: 'always',
      automatic_tax: { enabled: true },
      allow_promotion_codes: true,
      billing_address_collection: 'required',
      customer_update: { address: 'auto' },
    });
    expect(sent(t.sessionCalls[1])).toEqual({ allow_promotion_codes: true });
    expect(sent(t.sessionCalls[2])).toEqual({});
  });

  it('treats a false flag as off', async () => {
    const t = setup({ options: { [PAY]: { automaticTax: false, allowPromotionCodes: false } } });
    await t.checkout({ uid: 'user_1', priceId: PAY });
    expect(sent(t.sessionCalls[0])).toEqual({});
  });

  it('never reads an option from the request', async () => {
    const t = setup({ options: { [PAY]: { allowPromotionCodes: true } } });
    await t.checkout({
      uid: 'user_1',
      priceId: PAY,
      options: { automaticTax: true },
      automatic_tax: { enabled: true },
      allow_promotion_codes: false,
      customerCreation: 'always',
    } as never);
    expect(sent(t.sessionCalls[0])).toEqual({ allow_promotion_codes: true });
  });

  it('applies to a price sold from the catalogue too', async () => {
    const catalogue = {
      lookup: (id: string) =>
        Promise.resolve(id === 'price_fromCatalogue1' ? ('payment' as const) : undefined),
    };
    const t = setup({
      prices: {},
      catalogue,
      options: { price_fromCatalogue1: { customerCreation: 'always', allowPromotionCodes: true } },
    });
    await t.checkout({ uid: 'user_1', priceId: 'price_fromCatalogue1' });
    expect(sent(t.sessionCalls[0])).toEqual({
      customer_creation: 'always',
      allow_promotion_codes: true,
    });
  });

  it('refuses customerCreation for a catalogue price sold in subscription mode, with a fixed code and before Stripe or the store is touched', async () => {
    const catalogue = {
      lookup: (id: string) =>
        Promise.resolve(id === 'price_fromCatalogue1' ? ('subscription' as const) : undefined),
    };
    const store = createMemoryCustomerStore();
    const logs: { code: string }[] = [];
    const t = setup({
      prices: {},
      catalogue,
      store,
      log: (e) => logs.push(e),
      options: { price_fromCatalogue1: { customerCreation: 'always', allowPromotionCodes: true } },
    });
    expect(await t.checkout({ uid: 'user_1', priceId: 'price_fromCatalogue1' })).toEqual({
      ok: false,
      code: 'invalid_price_options',
    });
    expect(t.sessionCalls).toEqual([]);
    expect(t.customerCalls).toEqual([]);
    expect(await store.get('user_1')).toBeUndefined();
    expect(logs).toEqual([{ code: 'invalid_price_options' }]);
    const fine = setup({
      prices: {},
      catalogue,
      options: { price_fromCatalogue1: { allowPromotionCodes: true } },
    });
    expect(await fine.checkout({ uid: 'user_1', priceId: 'price_fromCatalogue1' })).toMatchObject({
      ok: true,
    });
  });

  it('leaves the other session parameters as they were', async () => {
    const plain = setup();
    const withOptions = setup({
      options: { [PAY]: { allowPromotionCodes: true, billingAddressCollection: 'required' } },
    });
    await plain.checkout({ uid: 'user_1', priceId: PAY });
    await withOptions.checkout({ uid: 'user_1', priceId: PAY });
    const rest: Record<string, unknown> = { ...withOptions.sessionCalls[0] };
    delete rest['allow_promotion_codes'];
    delete rest['billing_address_collection'];
    expect(rest).toEqual(plain.sessionCalls[0]);
  });
});

describe('Checkout options are checked when the config is defined', () => {
  const refused = (options: unknown) => () =>
    defineCheckoutConfig(base({ options: options as never }));

  it('refuses an unknown option name, for any price', () => {
    for (const name of [
      'shipping',
      'customer_creation',
      'automatic_tax',
      'taxIdCollection',
      'mode',
      'success_url',
      '__proto__',
      'constructor',
      '',
    ]) {
      expect(refused({ [PAY]: { [name]: true } }), name).toThrow(TypeError);
    }
    expect(refused({ [PAY]: { allowPromotionCodes: true, extra: 1 } })).toThrow(TypeError);
  });

  it('refuses a value that is not one the option allows', () => {
    for (const options of [
      { [PAY]: { customerCreation: 'never' } },
      { [PAY]: { customerCreation: true } },
      { [PAY]: { automaticTax: 'yes' } },
      { [PAY]: { automaticTax: 1 } },
      { [PAY]: { allowPromotionCodes: 'true' } },
      { [PAY]: { saveAddressToCustomer: 'yes' } },
      { [PAY]: { saveAddressToCustomer: 1 } },
      { [PAY]: { billingAddressCollection: 'always' } },
      { [PAY]: { billingAddressCollection: undefined, allowPromotionCodes: null } },
    ]) {
      expect(refused(options), JSON.stringify(options)).toThrow(TypeError);
    }
  });

  it('refuses options that are not an object of price ids to objects', () => {
    for (const options of [
      null,
      'x',
      5,
      [],
      [[PAY, {}]],
      { notAPrice: {} },
      { [PAY]: null },
      { [PAY]: 'x' },
      { [PAY]: [] },
    ]) {
      expect(refused(options), JSON.stringify(options)).toThrow(TypeError);
    }
  });

  it('refuses customerCreation on a price that the allowlist sells in subscription mode', () => {
    expect(refused({ [SUB]: { customerCreation: 'always' } })).toThrow(TypeError);
    expect(refused({ [SUB]: { allowPromotionCodes: true } })).not.toThrow();
  });

  it('accepts an empty options object and no options, and copies what it keeps', () => {
    expect(refused({})).not.toThrow();
    expect(defineCheckoutConfig(base()).options).toBeUndefined();
    const input = { [PAY]: { allowPromotionCodes: true } };
    const config = defineCheckoutConfig(base({ options: input }));
    input[PAY].allowPromotionCodes = false;
    expect(config.options?.[PAY]).toEqual({ allowPromotionCodes: true });
  });
});
