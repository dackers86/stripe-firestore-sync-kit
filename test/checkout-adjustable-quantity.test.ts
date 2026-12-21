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

describe('adjustable quantity per price', () => {
  it('lets the buyer change the quantity within the limits of the price, in both modes', async () => {
    for (const priceId of [PAY, SUB]) {
      const t = setup({
        quantities: { [priceId]: 3 },
        options: { [priceId]: { adjustableQuantity: { minimum: 2, maximum: 50 } } },
      });
      await t.checkout({ uid: 'user_1', priceId });
      expect(t.sessionCalls[0]?.line_items).toEqual([
        {
          price: priceId,
          quantity: 3,
          adjustable_quantity: { enabled: true, minimum: 2, maximum: 50 },
        },
      ]);
    }
  });

  it('sends the limits 1 and 99 when none are set, and nothing for a price without the option', async () => {
    const t = setup({ options: { [PAY]: { adjustableQuantity: {} } } });
    await t.checkout({ uid: 'user_1', priceId: PAY });
    await t.checkout({ uid: 'user_2', priceId: SUB, ...{ adjustableQuantity: { maximum: 5 } } });
    expect(t.sessionCalls[0]?.line_items[0]).toMatchObject({
      adjustable_quantity: { enabled: true, minimum: 1, maximum: 99 },
    });
    expect(t.sessionCalls[1]?.line_items[0]).not.toHaveProperty('adjustable_quantity');
  });

  it('refuses limits it cannot send, and a configured quantity outside them', () => {
    for (const adjustableQuantity of [
      true,
      null,
      { minimum: 0 },
      { minimum: 1.5 },
      { maximum: 1_000_000 },
      { minimum: 5, maximum: 5 },
      { minimum: 100 },
      { other: 1 },
    ]) {
      expect(() =>
        defineCheckoutConfig(
          base({ options: { [PAY]: { adjustableQuantity: adjustableQuantity as never } } }),
        ),
      ).toThrow(TypeError);
    }
    for (const quantity of [1, 11]) {
      expect(() =>
        defineCheckoutConfig(
          base({
            quantities: { [PAY]: quantity },
            options: { [PAY]: { adjustableQuantity: { minimum: 2, maximum: 10 } } },
          }),
        ),
      ).toThrow(TypeError);
    }
    // a price without an entry in quantities is sold with one, which must be inside the limits too
    expect(() =>
      defineCheckoutConfig(base({ options: { [PAY]: { adjustableQuantity: { minimum: 2 } } } })),
    ).toThrow(TypeError);
  });
});
