import { describe, expect, it } from 'vitest';
import { paymentStateOf } from '../src/payments/payment-state.js';
import type { PaymentIntentObject } from '../src/payments/types.js';
import { createCheckoutSession } from '../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createFakeStripe } from './support/fake-stripe.js';

const PAY = 'price_fakePayment1';
const OK_URL = 'https://app.example.test/checkout/done';
const CANCEL_URL = 'https://app.example.test/checkout/cancelled';

function intent(metadata: Record<string, string>): PaymentIntentObject {
  return {
    id: 'pi_test_0001',
    status: 'succeeded',
    amount: 1900,
    currency: 'gbp',
    livemode: false,
    created: 1_798_765_000,
    customer: 'cus_test_0001',
    metadata,
  };
}

describe('paymentStateOf: the price and the quantity', () => {
  it('copies the price id and the quantity from the metadata', () => {
    const state = paymentStateOf(
      intent({ firebaseUid: 'u1', kitPriceId: 'price_abc123', kitQuantity: '3' }),
      'u1',
      5,
    );
    expect(state).toMatchObject({ priceId: 'price_abc123', quantity: 3 });
  });

  it('leaves both fields out for a payment made before they were kept', () => {
    const state = paymentStateOf(intent({ firebaseUid: 'u1' }), 'u1', 5);
    expect(state).not.toHaveProperty('priceId');
    expect(state).not.toHaveProperty('quantity');
  });

  it('keeps the price without a quantity when only the price is there', () => {
    const state = paymentStateOf(
      intent({ firebaseUid: 'u1', kitPriceId: 'price_abc123' }),
      'u1',
      5,
    );
    expect(state.priceId).toBe('price_abc123');
    expect(state).not.toHaveProperty('quantity');
  });

  it('drops a value that is not a price id or a whole quantity from 1 to 10000', () => {
    for (const [kitPriceId, kitQuantity] of [
      ['prod_x', '0'],
      ['price_', '-1'],
      ['price_a b', '1.5'],
      ['price_ok', '10001'],
      ['price_ok', 'three'],
      ['x'.repeat(300), ' 2'],
    ] as const) {
      const state = paymentStateOf(intent({ firebaseUid: 'u1', kitPriceId, kitQuantity }), 'u1', 5);
      expect(state).not.toHaveProperty('quantity');
      if (!kitPriceId.startsWith('price_ok')) expect(state).not.toHaveProperty('priceId');
    }
  });
});

describe('createCheckoutSession: the payment metadata for a price that can be adjusted', () => {
  it('names the price but not the quantity, because the buyer may change it', async () => {
    const fake = createFakeStripe({});
    const checkout = createCheckoutSession({
      stripe: fake.client,
      store: createMemoryCustomerStore(),
      prices: { [PAY]: 'payment' },
      successUrls: [OK_URL],
      cancelUrls: [CANCEL_URL],
      options: { [PAY]: { adjustableQuantity: { maximum: 5 } } },
    });
    await checkout({ uid: 'user_1', priceId: PAY });
    expect(fake.sessionCalls[0]?.payment_intent_data).toEqual({
      metadata: { firebaseUid: 'user_1', kitPriceId: PAY },
    });
    expect(fake.sessionCalls[0]?.metadata).toEqual({ firebaseUid: 'user_1', kitPriceId: PAY });
  });

  it('keeps the quantity from the config when the price is fixed', async () => {
    const fake = createFakeStripe({});
    const checkout = createCheckoutSession({
      stripe: fake.client,
      store: createMemoryCustomerStore(),
      prices: { [PAY]: 'payment' },
      quantities: { [PAY]: 4 },
      successUrls: [OK_URL],
      cancelUrls: [CANCEL_URL],
    });
    await checkout({ uid: 'user_1', priceId: PAY });
    expect(fake.sessionCalls[0]?.payment_intent_data).toEqual({
      metadata: { firebaseUid: 'user_1', kitPriceId: PAY, kitQuantity: '4' },
    });
    expect(fake.sessionCalls[0]?.metadata).toEqual({
      firebaseUid: 'user_1',
      kitPriceId: PAY,
      kitQuantity: '4',
    });
  });
});
