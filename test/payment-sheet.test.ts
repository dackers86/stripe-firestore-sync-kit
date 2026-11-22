import { describe, expect, it } from 'vitest';
import {
  createPaymentSheet,
  definePaymentSheetConfig,
  type PaymentSheetConfigInput,
  type PaymentSheetLogEntry,
} from '../src/payment-sheet/create-payment-sheet.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { STRIPE_API_VERSION } from '../src/checkout/stripe-client.js';
import {
  PRICE_ONE_OFF,
  createFakePaymentSheetStripe,
  type FakePaymentSheetOptions,
} from './support/fake-payment-sheet-stripe.js';

const UID = 'uid-fake-001';
const OTHER_UID = 'uid-fake-002';
const PRICE = 'price_oneoff1';
const SUBSCRIPTION_PRICE = 'price_subscr1';
const OFF_LIST = 'price_notlisted1';

function setup(
  stripeOptions: FakePaymentSheetOptions = {},
  overrides: Partial<PaymentSheetConfigInput> = {},
) {
  const fake = createFakePaymentSheetStripe(stripeOptions);
  const store = createMemoryCustomerStore();
  const logs: PaymentSheetLogEntry[] = [];
  const config: PaymentSheetConfigInput = {
    stripe: fake.client,
    store,
    prices: { [PRICE]: 'payment', [SUBSCRIPTION_PRICE]: 'subscription' },
    log: (e) => logs.push(e),
    ...overrides,
  };
  return { ...fake, store, logs, sheet: createPaymentSheet(config) };
}

describe('createPaymentSheet: success', () => {
  it('returns the client secret, the ephemeral key secret and the customer id, and nothing else', async () => {
    const s = setup();
    const result = await s.sheet({ uid: UID, priceId: PRICE });
    expect(result).toEqual({
      ok: true,
      clientSecret: 'pi_fake1_secret_fake1',
      ephemeralKeySecret: 'ek_test_fakesecret1',
      customerId: 'cus_fake1',
    });
    expect(Object.keys(result).sort()).toEqual([
      'clientSecret',
      'customerId',
      'ephemeralKeySecret',
      'ok',
    ]);
  });

  it('creates the customer through the store once and reuses it on the next call', async () => {
    const s = setup();
    await s.sheet({ uid: UID, priceId: PRICE });
    await s.sheet({ uid: UID, priceId: PRICE });
    expect(s.customerCalls).toHaveLength(1);
    expect(await s.store.get(UID)).toBe('cus_fake1');
    expect(s.intentCalls.map((c) => c.customer)).toEqual(['cus_fake1', 'cus_fake1']);
  });

  it('uses an existing customer from the store without creating one', async () => {
    const s = setup();
    await s.store.putIfAbsent(UID, 'cus_existing1');
    const result = await s.sheet({ uid: UID, priceId: PRICE });
    expect(result).toMatchObject({ ok: true, customerId: 'cus_existing1' });
    expect(s.customerCalls).toEqual([]);
  });

  it("never mixes users: each user's own customer is used", async () => {
    const s = setup();
    await s.store.putIfAbsent(UID, 'cus_one');
    await s.store.putIfAbsent(OTHER_UID, 'cus_two');
    await s.sheet({ uid: OTHER_UID, priceId: PRICE });
    expect(s.intentCalls[0]?.customer).toBe('cus_two');
    expect(s.keyCalls[0]?.params).toEqual({ customer: 'cus_two' });
  });

  it('takes the amount and the currency from the Stripe price, times the server-side quantity', async () => {
    const s = setup({}, { quantities: { [PRICE]: 3 } });
    await s.sheet({ uid: UID, priceId: PRICE });
    expect(s.intentCalls).toEqual([
      {
        amount: 3297,
        currency: 'eur',
        customer: 'cus_fake1',
        automatic_payment_methods: { enabled: true },
        metadata: { firebaseUid: UID },
      },
    ]);
    expect(s.priceCalls).toEqual([PRICE]);
  });

  it('uses a quantity of one when the price has no entry', async () => {
    const s = setup();
    await s.sheet({ uid: UID, priceId: PRICE });
    expect(s.intentCalls[0]?.amount).toBe(1099);
  });

  it("creates the ephemeral key for the user's customer with the kit's pinned API version", async () => {
    const s = setup();
    await s.sheet({ uid: UID, priceId: PRICE });
    expect(s.keyCalls).toEqual([
      { params: { customer: 'cus_fake1' }, apiVersion: STRIPE_API_VERSION },
    ]);
  });

  it('logs only a fixed code', async () => {
    const s = setup();
    await s.sheet({ uid: UID, priceId: PRICE });
    expect(s.logs).toEqual([{ code: 'payment_sheet_created' }]);
  });
});

