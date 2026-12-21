import { describe, expect, it } from 'vitest';
import { createPaymentSheet } from '../src/payment-sheet/create-payment-sheet.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import {
  createFakePaymentSheetStripe,
  PRICE_ONE_OFF,
} from './support/fake-payment-sheet-stripe.js';

describe('a price with transform_quantity', () => {
  it('is refused, because unit amount times quantity is not what it costs', async () => {
    const price = { ...PRICE_ONE_OFF, transform_quantity: { divide_by: 10, round: 'up' } };
    const fake = createFakePaymentSheetStripe({ prices: { price_oneoff1: price } });
    const sheet = createPaymentSheet({
      erased: false,
      stripe: fake.client,
      store: createMemoryCustomerStore(),
      prices: { price_oneoff1: 'payment' },
      quantities: { price_oneoff1: 10 },
    });
    expect(await sheet({ uid: 'uid-fake-001', priceId: 'price_oneoff1' })).toEqual({
      ok: false,
      code: 'price_not_supported',
    });
    expect(fake.intentCalls).toEqual([]);
    expect(fake.customerCalls).toEqual([]);
  });
});
