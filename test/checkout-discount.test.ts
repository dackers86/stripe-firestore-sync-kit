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

describe('server-chosen discount per price', () => {
  it('sends the coupon or the promotion code of the price, in both modes', async () => {
    for (const priceId of [PAY, SUB]) {
      const coupon = setup({ options: { [priceId]: { discount: { coupon: 'SPRING-25' } } } });
      await coupon.checkout({ uid: 'user_1', priceId });
      expect(coupon.sessionCalls[0]).toMatchObject({ discounts: [{ coupon: 'SPRING-25' }] });
      const code = setup({
        options: { [priceId]: { discount: { promotionCode: 'promo_fake1' } } },
      });
      await code.checkout({ uid: 'user_1', priceId });
      expect(code.sessionCalls[0]).toMatchObject({
        discounts: [{ promotion_code: 'promo_fake1' }],
      });
    }
  });

  it('sends no discount for a price without one, and never one from the request', async () => {
    const t = setup({ options: { [SUB]: { discount: { coupon: 'SPRING-25' } } } });
    await t.checkout({
      uid: 'user_1',
      priceId: PAY,
      ...{ discounts: [{ coupon: 'x' }], discount: { coupon: 'x' } },
    });
    expect(t.sessionCalls[0]).not.toHaveProperty('discounts');
  });

  it('refuses a discount it cannot send', () => {
    for (const discount of [
      'SPRING-25',
      {},
      { coupon: '' },
      { coupon: 'a b' },
      { coupon: 'a', promotionCode: 'promo_fake1' },
      { promotionCode: 'SPRING' },
      { other: 'a' },
      null,
    ]) {
      expect(() =>
        defineCheckoutConfig(base({ options: { [PAY]: { discount: discount as never } } })),
      ).toThrow(TypeError);
    }
  });

  it('refuses a discount together with allowPromotionCodes, which Stripe does not accept', () => {
    expect(() =>
      defineCheckoutConfig(
        base({
          options: { [PAY]: { discount: { coupon: 'a' }, allowPromotionCodes: true } },
        }),
      ),
    ).toThrow(TypeError);
  });

  it('keeps its own copy of the discount', async () => {
    const discount = { coupon: 'SPRING-25' };
    const t = setup({ options: { [PAY]: { discount } } });
    discount.coupon = 'CHANGED';
    await t.checkout({ uid: 'user_1', priceId: PAY });
    expect(t.sessionCalls[0]).toMatchObject({ discounts: [{ coupon: 'SPRING-25' }] });
  });
});
