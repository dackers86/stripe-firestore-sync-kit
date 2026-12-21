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

function input(extra: Partial<CheckoutConfigInput> = {}) {
  const fake = createFakeStripe();
  const config: CheckoutConfigInput = {
    stripe: fake.client,
    store: createMemoryCustomerStore(),
    prices: { [PAY]: 'payment', [SUB]: 'subscription' },
    successUrls: [OK],
    cancelUrls: [NO],
    ...extra,
  };
  return { ...fake, config };
}

const keep = { automaticTax: true, keepCustomerAddress: true };

describe('keepCustomerAddress', () => {
  it.each([PAY, SUB])('sends automatic tax without customer_update for %s', async (priceId) => {
    const t = input({ options: { [priceId]: keep } });
    await createCheckoutSession(t.config)({ uid: 'user_1', priceId });
    expect(t.sessionCalls[0]?.automatic_tax).toEqual({ enabled: true });
    expect(t.sessionCalls[0]).not.toHaveProperty('customer_update');
  });

  it('still lets Checkout save the name, and only the name, with tax ID collection', async () => {
    const t = input({ taxIdCollection: 'optional', options: { [SUB]: keep } });
    await createCheckoutSession(t.config)({ uid: 'user_1', priceId: SUB });
    expect(t.sessionCalls[0]?.customer_update).toEqual({ name: 'auto' });
  });

  it('changes nothing for another price', async () => {
    const t = input({ options: { [PAY]: keep, [SUB]: { automaticTax: true } } });
    await createCheckoutSession(t.config)({ uid: 'user_1', priceId: SUB });
    expect(t.sessionCalls[0]?.customer_update).toEqual({ address: 'auto' });
  });

  it.each([
    ['not a boolean', { automaticTax: true, keepCustomerAddress: 'yes' }],
    ['without automaticTax', { keepCustomerAddress: true }],
    ['with saveAddressToCustomer', { ...keep, saveAddressToCustomer: true }],
  ])('is refused %s', (_name, options) => {
    const t = input({ options: { [PAY]: options as never } });
    expect(() => defineCheckoutConfig(t.config)).toThrow(TypeError);
  });
});
