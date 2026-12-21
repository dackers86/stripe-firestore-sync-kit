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

describe('invoice_creation for one-off Checkout', () => {
  it('asks Checkout for an invoice with the user id in its metadata', async () => {
    const t = setup({ options: { [PAY]: { invoiceCreation: true } } });
    await t.checkout({ uid: 'user_1', priceId: PAY });
    expect(t.sessionCalls[0]).toMatchObject({
      invoice_creation: { enabled: true, invoice_data: { metadata: { firebaseUid: 'user_1' } } },
    });
  });

  it('sends nothing when it is off or unset, and never takes it from the request', async () => {
    for (const options of [undefined, { [PAY]: { invoiceCreation: false } }]) {
      const t = setup(options === undefined ? {} : { options });
      await t.checkout({ uid: 'user_1', priceId: PAY, ...{ invoiceCreation: true } });
      expect(t.sessionCalls[0]).not.toHaveProperty('invoice_creation');
    }
  });

  it('refuses it for a subscription price and for a value that is not a boolean', () => {
    expect(() =>
      defineCheckoutConfig(base({ options: { [SUB]: { invoiceCreation: true } } })),
    ).toThrow(TypeError);
    expect(() =>
      defineCheckoutConfig(base({ options: { [PAY]: { invoiceCreation: 'yes' as never } } })),
    ).toThrow(TypeError);
  });

  it('refuses a catalogue price sold as a subscription with invalid_price_options, before Stripe', async () => {
    const t = setup({
      catalogue: { lookup: () => Promise.resolve('subscription') },
      options: { price_fakeCatalogue1: { invoiceCreation: true } },
    });
    await expect(t.checkout({ uid: 'user_1', priceId: 'price_fakeCatalogue1' })).resolves.toEqual({
      ok: false,
      code: 'invalid_price_options',
    });
    expect(t.sessionCalls).toHaveLength(0);
  });
});
