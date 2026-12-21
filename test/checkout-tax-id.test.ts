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
const OK = 'https://app.example.test/done';
const NO = 'https://app.example.test/back';

function setup(extra: Partial<CheckoutConfigInput> = {}) {
  const fake = createFakeStripe();
  const config: CheckoutConfigInput = {
    stripe: fake.client,
    store: createMemoryCustomerStore(),
    prices: { [PAY]: 'payment', [SUB]: 'subscription' },
    successUrls: [OK],
    cancelUrls: [NO],
    ...extra,
  };
  return { ...fake, checkout: createCheckoutSession(config) };
}

describe('the Checkout tax ID collection setting', () => {
  it('sends no tax_id_collection by default', async () => {
    const t = setup();
    await t.checkout({ uid: 'user_1', priceId: PAY });
    expect(t.sessionCalls[0]).not.toHaveProperty('tax_id_collection');
  });

  it("'optional' enables collection without requiring it, in both modes", async () => {
    const t = setup({ taxIdCollection: 'optional' });
    await t.checkout({ uid: 'user_1', priceId: PAY });
    await t.checkout({ uid: 'user_1', priceId: SUB });
    expect(t.sessionCalls.map((c) => c.tax_id_collection)).toEqual([
      { enabled: true, required: 'never' },
      { enabled: true, required: 'never' },
    ]);
  });

  it("'if_supported' requires a tax ID when collection is supported for the billing country", async () => {
    const t = setup({ taxIdCollection: 'if_supported' });
    await t.checkout({ uid: 'user_1', priceId: PAY });
    expect(t.sessionCalls[0]?.tax_id_collection).toEqual({
      enabled: true,
      required: 'if_supported',
    });
  });

  it('comes from the configuration only: nothing in the request can set or change it', async () => {
    const t = setup();
    await t.checkout({
      uid: 'user_1',
      priceId: PAY,
      taxIdCollection: 'if_supported',
      tax_id_collection: { enabled: true },
    } as never);
    expect(t.sessionCalls[0]).not.toHaveProperty('tax_id_collection');
    const on = setup({ taxIdCollection: 'optional' });
    await on.checkout({ uid: 'user_1', priceId: PAY, taxIdCollection: 'if_supported' } as never);
    expect(on.sessionCalls[0]?.tax_id_collection).toEqual({ enabled: true, required: 'never' });
  });

  it('lets Checkout save the name and address, merged with the price options', async () => {
    const t = setup({
      taxIdCollection: 'optional',
      options: { [SUB]: { automaticTax: true, saveAddressToCustomer: true } },
    });
    await t.checkout({ uid: 'user_1', priceId: PAY });
    await t.checkout({ uid: 'user_1', priceId: SUB });
    expect(t.sessionCalls.map((c) => c.customer_update)).toEqual([
      { address: 'auto', name: 'auto' },
      { address: 'auto', name: 'auto' },
    ]);
  });

  it('leaves the other session parameters as they were', async () => {
    const plain = setup();
    const tax = setup({ taxIdCollection: 'optional' });
    await plain.checkout({ uid: 'user_1', priceId: SUB });
    await tax.checkout({ uid: 'user_1', priceId: SUB });
    // `kitRequest` is a digest of everything sent, so it differs with the setting
    const without = (call: (typeof tax.sessionCalls)[number] | undefined) => {
      const rest: Record<string, unknown> = { ...call };
      delete rest['tax_id_collection'];
      delete rest['customer_update'];
      return { ...rest, metadata: { ...call?.metadata, kitRequest: '' } };
    };
    expect(without(tax.sessionCalls[0])).toEqual(without(plain.sessionCalls[0]));
  });

  it('refuses any other value when the config is defined', () => {
    const base = {
      stripe: setup().client,
      store: createMemoryCustomerStore(),
      prices: { [PAY]: 'payment' as const },
      successUrls: [OK],
      cancelUrls: [NO],
    };
    for (const bad of ['required', 'always', '', true, 1, null, {}, ['optional']]) {
      expect(
        () => defineCheckoutConfig({ ...base, taxIdCollection: bad as never }),
        JSON.stringify(bad),
      ).toThrow(TypeError);
    }
    expect(defineCheckoutConfig({ ...base, taxIdCollection: 'optional' }).taxIdCollection).toBe(
      'optional',
    );
    expect(defineCheckoutConfig(base).taxIdCollection).toBeUndefined();
  });
});
