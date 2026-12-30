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

describe('createPaymentSheet: a second call', () => {
  const NOW = Date.parse('2026-11-23T12:00:00Z');
  const MINUTE = 60 * 1000;

  it('makes one payment intent when the same user calls twice in a row', async () => {
    const s = setup({}, { now: () => NOW });
    expect((await s.sheet({ uid: UID, priceId: PRICE })).ok).toBe(true);
    expect((await s.sheet({ uid: UID, priceId: PRICE })).ok).toBe(true);
    expect(s.intentKeys).toHaveLength(2);
    expect(s.intentKeys[0]).toBe(s.intentKeys[1]);
    expect(s.createdIntents()).toBe(1);
  });

  it('makes one payment intent when the same user calls twice at the same time', async () => {
    const s = setup({}, { now: () => NOW });
    const answers = await Promise.all([
      s.sheet({ uid: UID, priceId: PRICE }),
      s.sheet({ uid: UID, priceId: PRICE }),
    ]);
    expect(answers.every((a) => a.ok)).toBe(true);
    expect(s.createdIntents()).toBe(1);
  });

  it('makes a new payment intent for another user, another price, or a later window', async () => {
    let now = NOW;
    const s = setup(
      { prices: { [PRICE]: PRICE_ONE_OFF, price_oneoff2: PRICE_ONE_OFF } },
      { now: () => now, prices: { [PRICE]: 'payment', price_oneoff2: 'payment' } },
    );
    await s.sheet({ uid: UID, priceId: PRICE });
    await s.sheet({ uid: OTHER_UID, priceId: PRICE });
    await s.sheet({ uid: UID, priceId: 'price_oneoff2' });
    now = NOW + 11 * MINUTE;
    await s.sheet({ uid: UID, priceId: PRICE });
    expect(new Set(s.intentKeys).size).toBe(4);
  });

  it('sends a key that hides the user id and the price id', async () => {
    const s = setup({}, { now: () => NOW });
    await s.sheet({ uid: UID, priceId: PRICE });
    expect(s.intentKeys[0]).toMatch(/^kit-pay-[a-f0-9]{64}$/);
    expect(s.intentKeys[0]).not.toContain(UID);
    expect(s.intentKeys[0]).not.toContain(PRICE);
  });
});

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
        metadata: { firebaseUid: UID, kitPriceId: PRICE, kitQuantity: '3' },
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

describe('createPaymentSheet: what the caller cannot set', () => {
  it('ignores an amount, a currency, a customer and any other field in the request', async () => {
    const s = setup();
    await s.store.putIfAbsent(UID, 'cus_mine');
    const hostile = {
      uid: UID,
      priceId: PRICE,
      amount: 1,
      currency: 'usd',
      customer: 'cus_someone_else',
      customerId: 'cus_someone_else',
      quantity: 9999,
      metadata: { firebaseUid: 'uid-other' },
    };
    const result = await s.sheet(hostile);
    expect(result).toMatchObject({ ok: true, customerId: 'cus_mine' });
    expect(s.intentCalls).toEqual([
      {
        amount: 1099,
        currency: 'eur',
        customer: 'cus_mine',
        automatic_payment_methods: { enabled: true },
        metadata: { firebaseUid: UID, kitPriceId: PRICE, kitQuantity: '1' },
      },
    ]);
    expect(s.keyCalls[0]?.params).toEqual({ customer: 'cus_mine' });
  });

  it('refuses a price that is not on the allowlist before Stripe or the store is touched', async () => {
    const s = setup({ prices: { [OFF_LIST]: { ...PRICE_ONE_OFF, id: OFF_LIST } } });
    for (const priceId of [OFF_LIST, 'price_', 'toString', '__proto__', 'constructor']) {
      expect(await s.sheet({ uid: UID, priceId })).toEqual({
        ok: false,
        code: 'price_not_allowed',
      });
    }
    expect(s.priceCalls).toEqual([]);
    expect(s.customerCalls).toEqual([]);
    expect(await s.store.get(UID)).toBeUndefined();
  });

  it('refuses a price that is sold in subscription mode: the payment sheet here is for one-off payments', async () => {
    const s = setup();
    expect(await s.sheet({ uid: UID, priceId: SUBSCRIPTION_PRICE })).toEqual({
      ok: false,
      code: 'price_not_supported',
    });
    expect(s.priceCalls).toEqual([]);
    expect(s.customerCalls).toEqual([]);
  });
});

describe('createPaymentSheet: refusals carry a fixed code and nothing else', () => {
  it('refuses a caller who is not signed in', async () => {
    const s = setup();
    for (const uid of [undefined, '', 'a/b', 'x'.repeat(129), 'bad\u0000id', 42, null, {}]) {
      expect(await s.sheet({ uid: uid as never, priceId: PRICE })).toEqual({
        ok: false,
        code: 'unauthenticated',
      });
    }
    expect(s.priceCalls).toEqual([]);
    expect(s.customerCalls).toEqual([]);
  });

  it('refuses a request without a usable price id', async () => {
    const s = setup();
    for (const priceId of [undefined, '', 5, null, {}, ['x']]) {
      expect(await s.sheet({ uid: UID, priceId })).toEqual({ ok: false, code: 'invalid_request' });
    }
  });

  it('refuses a price that Stripe does not have, is inactive, is recurring, is live-mode or has no fixed amount', async () => {
    const run = async (price: unknown, code: string) => {
      const s = setup({ prices: { [PRICE]: price as never } });
      expect(await s.sheet({ uid: UID, priceId: PRICE })).toEqual({ ok: false, code });
      expect(s.intentCalls).toEqual([]);
      expect(s.keyCalls).toEqual([]);
    };
    await run(null, 'price_not_supported');
    await run({ ...PRICE_ONE_OFF, active: false }, 'price_not_supported');
    await run({ ...PRICE_ONE_OFF, recurring: { interval: 'month' } }, 'price_not_supported');
    await run({ ...PRICE_ONE_OFF, unit_amount: null }, 'price_not_supported');
    await run({ ...PRICE_ONE_OFF, unit_amount: 0 }, 'price_not_supported');
    await run({ ...PRICE_ONE_OFF, unit_amount: 12.5 }, 'price_not_supported');
    await run({ ...PRICE_ONE_OFF, currency: '' }, 'price_not_supported');
    await run({ ...PRICE_ONE_OFF, livemode: true }, 'live_mode_refused');
    await run({ ...PRICE_ONE_OFF, livemode: 'false' }, 'live_mode_refused');
  });

  it('refuses an amount above the largest Stripe accepts', async () => {
    const s = setup(
      { prices: { [PRICE]: { ...PRICE_ONE_OFF, unit_amount: 99_999_999 } } },
      { quantities: { [PRICE]: 2 } },
    );
    expect(await s.sheet({ uid: UID, priceId: PRICE })).toEqual({
      ok: false,
      code: 'price_not_supported',
    });
    expect(s.intentCalls).toEqual([]);
  });

  it('accepts exactly the largest amount Stripe accepts and refuses one more', async () => {
    const top = setup({ prices: { [PRICE]: { ...PRICE_ONE_OFF, unit_amount: 99_999_999 } } });
    expect(await top.sheet({ uid: UID, priceId: PRICE })).toMatchObject({ ok: true });
    expect(top.intentCalls[0]?.amount).toBe(99_999_999);
    const over = setup(
      { prices: { [PRICE]: { ...PRICE_ONE_OFF, unit_amount: 50_000_000 } } },
      { quantities: { [PRICE]: 2 } },
    );
    expect(await over.sheet({ uid: UID, priceId: PRICE })).toEqual({
      ok: false,
      code: 'price_not_supported',
    });
  });

  it('refuses a live-mode ephemeral key or payment intent, and answers nothing of them', async () => {
    for (const over of [
      { key: { secret: 'ek_live_fakesecret1', livemode: true } },
      { key: { secret: 'ek_test_fakesecret1', livemode: undefined } },
      { intent: { client_secret: 'pi_live_secret', livemode: true } },
      { intent: { client_secret: 'pi_secret', livemode: 'no' } },
    ]) {
      const s = setup(over);
      const result = await s.sheet({ uid: UID, priceId: PRICE });
      expect(result).toEqual({ ok: false, code: 'live_mode_refused' });
      expect(JSON.stringify(result)).not.toContain('secret');
    }
  });

  it('answers upstream_error when Stripe or the store fails, with no message', async () => {
    const boom = new Error(`boom ${['sk', 'test', 'secretvalue'].join('_')} cus_leak`);
    for (const over of [
      { failCustomer: boom },
      { failPrice: boom },
      { failKey: boom },
      { failIntent: boom },
      { key: { secret: undefined, livemode: false } },
      { key: { secret: '', livemode: false } },
      { intent: { client_secret: null, livemode: false } },
      { intent: { client_secret: undefined, livemode: false } },
    ]) {
      const s = setup(over);
      const result = await s.sheet({ uid: UID, priceId: PRICE });
      expect(result).toEqual({ ok: false, code: 'upstream_error' });
      expect(JSON.stringify(result)).not.toMatch(/sk_test|cus_|secret value|boom/);
    }
    const s = setup();
    s.store.get = () => Promise.reject(new Error('store down'));
    expect(
      await createPaymentSheet({
        stripe: s.client,
        store: s.store,
        prices: { [PRICE]: 'payment' },
      })({ uid: UID, priceId: PRICE }),
    ).toEqual({
      ok: false,
      code: 'upstream_error',
    });
  });

  it('creates no payment intent when the ephemeral key could not be made, and no key when the price is refused', async () => {
    const s = setup({ failKey: new Error('x') });
    await s.sheet({ uid: UID, priceId: PRICE });
    expect(s.intentCalls).toEqual([]);
    const t = setup({ prices: { [PRICE]: { ...PRICE_ONE_OFF, livemode: true } } });
    await t.sheet({ uid: UID, priceId: PRICE });
    expect(t.keyCalls).toEqual([]);
    expect(t.customerCalls).toEqual([]);
  });
});

describe('createPaymentSheet: logs and secrets', () => {
  it('no log line and no result holds a user id, price, customer, amount, key or message', async () => {
    const s = setup({
      failIntent: new Error(`secret ${['sk', 'test', 'abcdefgh'].join('_')} cus_xyz`),
    });
    const result = await s.sheet({ uid: UID, priceId: PRICE });
    const text = JSON.stringify([s.logs, result]);
    for (const leak of [UID, PRICE, 'cus_', 'sk_test', 'ek_test', '1099', 'eur'])
      expect(text).not.toContain(leak);
    expect(s.logs).toEqual([{ code: 'upstream_error', errorClass: 'Error' }]);
  });

  it('a logger that throws never changes the answer', async () => {
    const s = setup(
      {},
      {
        log: () => {
          throw new Error('logger down');
        },
      },
    );
    expect(await s.sheet({ uid: UID, priceId: PRICE })).toMatchObject({ ok: true });
    expect(await s.sheet({ uid: undefined, priceId: PRICE })).toEqual({
      ok: false,
      code: 'unauthenticated',
    });
  });
});

describe('definePaymentSheetConfig', () => {
  const store = createMemoryCustomerStore();
  const { client } = createFakePaymentSheetStripe();
  it('accepts a complete config and copies the allowlist', () => {
    const prices: Record<string, 'payment' | 'subscription'> = { [PRICE]: 'payment' };
    const config = definePaymentSheetConfig({ stripe: client, store, prices });
    prices['price_added1'] = 'payment';
    expect(Object.keys(config.prices)).toEqual([PRICE]);
  });
  it('refuses a missing or incomplete Stripe client, store or allowlist', () => {
    const base = { stripe: client, store, prices: { [PRICE]: 'payment' as const } };
    expect(() => definePaymentSheetConfig({ ...base, stripe: {} as never })).toThrow(
      /stripe must provide/,
    );
    for (const part of ['customers', 'prices', 'ephemeralKeys', 'paymentIntents'] as const) {
      expect(
        () => definePaymentSheetConfig({ ...base, stripe: { ...client, [part]: undefined } }),
        part,
      ).toThrow(/stripe must provide/);
    }
    expect(() =>
      definePaymentSheetConfig({
        ...base,
        store: { get: () => Promise.resolve(undefined) } as never,
      }),
    ).toThrow(/store must provide/);
    expect(() => definePaymentSheetConfig({ ...base, prices: {} })).toThrow(/at least one price/);
    for (const prices of [{ nope: 'payment' }, { [PRICE]: 'weekly' }, { [PRICE]: 5 }]) {
      expect(() => definePaymentSheetConfig({ ...base, prices: prices as never })).toThrow(
        /price ids/,
      );
    }
  });
  it('checks the quantities like Checkout does', () => {
    const base = { stripe: client, store, prices: { [PRICE]: 'payment' as const } };
    expect(
      definePaymentSheetConfig({ ...base, quantities: { [PRICE]: 10_000 } }).quantities,
    ).toEqual({ [PRICE]: 10_000 });
    for (const quantities of [
      { [PRICE]: 0 },
      { [PRICE]: 10_001 },
      { [PRICE]: 1.5 },
      { bad: 1 },
      [],
      'x',
    ]) {
      expect(() => definePaymentSheetConfig({ ...base, quantities: quantities as never })).toThrow(
        /quantities/,
      );
    }
  });
});
