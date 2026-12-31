import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import {
  createCheckoutSession,
  customerIdempotencyKey,
  defineCheckoutConfig,
  type CheckoutConfigInput,
  type CheckoutLogEntry,
} from '../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import type { CustomerStore } from '../src/checkout/types.js';
import { createFakeStripe, type FakeStripeOptions } from './support/fake-stripe.js';

const PAY = 'price_fakePayment1';
const SUB = 'price_fakeSubscription1';
const OK_URL = 'https://app.example.test/checkout/done';
const OK_URL_2 = 'https://app.example.test/checkout/done-2';
const CANCEL_URL = 'https://app.example.test/checkout/cancelled';
const UID = 'uid-fake-001';

function setup(
  stripeOptions: FakeStripeOptions = {},
  overrides: Partial<CheckoutConfigInput> = {},
) {
  const fake = createFakeStripe(stripeOptions);
  const store = createMemoryCustomerStore();
  const logs: CheckoutLogEntry[] = [];
  const config: CheckoutConfigInput = {
    stripe: fake.client,
    store,
    prices: { [PAY]: 'payment', [SUB]: 'subscription' },
    successUrls: [OK_URL, OK_URL_2],
    cancelUrls: [CANCEL_URL],
    log: (e) => logs.push(e),
    ...overrides,
  };
  return { ...fake, store, logs, checkout: createCheckoutSession(config), config };
}

describe('createCheckoutSession: success paths', () => {
  it('creates a payment-mode session for a new customer and returns only the url', async () => {
    const s = setup();
    const result = await s.checkout({ uid: UID, priceId: PAY });
    expect(result).toEqual({ ok: true, url: 'https://checkout.stripe.com/c/pay/cs_test_fake1' });
    expect(s.customerCalls).toEqual([
      {
        params: { metadata: { firebaseUid: UID } },
        idempotencyKey: `kit-customer-${createHash('sha256').update(UID).digest('hex')}`,
      },
    ]);
    expect(s.sessionCalls).toEqual([
      {
        mode: 'payment',
        customer: 'cus_fake1',
        line_items: [{ price: PAY, quantity: 1 }],
        success_url: OK_URL,
        cancel_url: CANCEL_URL,
        metadata: { firebaseUid: UID, kitPriceId: PAY, kitQuantity: '1' },
        payment_intent_data: {
          metadata: { firebaseUid: UID, kitPriceId: PAY, kitQuantity: '1' },
        },
      },
    ]);
    expect(await s.store.get(UID)).toBe('cus_fake1');
  });

  it('creates a subscription-mode session when the allowlisted price is a subscription price', async () => {
    const s = setup();
    await s.checkout({ uid: UID, priceId: SUB });
    const call = s.sessionCalls[0];
    expect(call?.mode).toBe('subscription');
    expect(call?.subscription_data).toEqual({ metadata: { firebaseUid: UID } });
    expect(call?.payment_intent_data).toBeUndefined();
  });

  it('reuses the stored customer for the same uid and never creates a second one', async () => {
    const s = setup();
    await s.checkout({ uid: UID, priceId: PAY });
    await s.checkout({ uid: UID, priceId: SUB });
    expect(s.customerCalls).toHaveLength(1);
    expect(s.sessionCalls.map((c) => c.customer)).toEqual(['cus_fake1', 'cus_fake1']);
    await s.checkout({ uid: 'uid-fake-002', priceId: PAY });
    expect(s.customerCalls).toHaveLength(2);
    expect(s.sessionCalls[2]?.customer).toBe('cus_fake2');
  });

  it('uses a customer that is already in the store without calling Stripe for it', async () => {
    const s = setup();
    await s.store.putIfAbsent(UID, 'cus_existing');
    await s.checkout({ uid: UID, priceId: PAY });
    expect(s.customerCalls).toHaveLength(0);
    expect(s.sessionCalls[0]?.customer).toBe('cus_existing');
  });

  it('lets two concurrent first calls for one uid end on one customer', async () => {
    const s = setup();
    const [a, b] = await Promise.all([
      s.checkout({ uid: UID, priceId: PAY }),
      s.checkout({ uid: UID, priceId: PAY }),
    ]);
    expect(a.ok && b.ok).toBe(true);
    expect(new Set(s.sessionCalls.map((c) => c.customer)).size).toBe(1);
    expect(await s.store.get(UID)).toBe(s.sessionCalls[0]?.customer);
  });

  it('keeps the user id out of the idempotency key: a stable hash, within the 255 characters Stripe allows', () => {
    const key = customerIdempotencyKey(UID);
    expect(key).toBe(customerIdempotencyKey(UID));
    expect(key).not.toBe(customerIdempotencyKey('uid-fake-002'));
    expect(key).not.toContain(UID);
    expect(key.length).toBeLessThanOrEqual(255);
    expect(customerIdempotencyKey('a'.repeat(128)).length).toBeLessThanOrEqual(255);
  });

  it('recovers when a concurrent first call made Stripe refuse this one: it uses the customer the other call stored', async () => {
    const s = setup();
    const refusing = {
      ...s.client,
      customers: {
        create: async () => {
          await s.store.putIfAbsent(UID, 'cus_winner'); // the other call finished first
          throw new Error('conflict with a request that is still running');
        },
      },
    };
    const checkout = createCheckoutSession({ ...s.config, stripe: refusing });
    expect(await checkout({ uid: UID, priceId: PAY })).toEqual({
      ok: true,
      url: 'https://checkout.stripe.com/c/pay/cs_test_fake1',
    });
    expect(s.sessionCalls[0]?.customer).toBe('cus_winner');
  });

  it('accepts a success and a cancel url only when it is exactly on the allowlist', async () => {
    const s = setup();
    await s.checkout({ uid: UID, priceId: PAY, successUrl: OK_URL_2, cancelUrl: CANCEL_URL });
    expect(s.sessionCalls[0]?.success_url).toBe(OK_URL_2);
    expect(s.sessionCalls[0]?.cancel_url).toBe(CANCEL_URL);
  });
});

describe('createCheckoutSession: refusals (fixed codes, nothing created)', () => {
  const none = (s: ReturnType<typeof setup>) => {
    expect(s.customerCalls).toEqual([]);
    expect(s.sessionCalls).toEqual([]);
  };

  it('refuses an unauthenticated call', async () => {
    for (const uid of [
      undefined,
      '',
      'a/b',
      'a'.repeat(129),
      'bad\nuid',
      'bad\u0000uid',
      42 as never,
    ]) {
      const s = setup();
      expect(await s.checkout({ uid, priceId: PAY }), String(uid)).toEqual({
        ok: false,
        code: 'unauthenticated',
      });
      none(s);
      expect(await s.store.get(String(uid))).toBeUndefined();
    }
  });

  it('refuses a request whose price id or urls are not strings', async () => {
    for (const request of [
      { uid: UID, priceId: undefined },
      { uid: UID, priceId: '' },
      { uid: UID, priceId: 7 },
      { uid: UID, priceId: { price: PAY } },
      { uid: UID, priceId: PAY, successUrl: 5 },
      { uid: UID, priceId: PAY, cancelUrl: {} },
    ]) {
      const s = setup();
      expect(await s.checkout(request)).toEqual({ ok: false, code: 'invalid_request' });
      none(s);
    }
  });

  it('refuses a price id that is not on the allowlist, including object-prototype names', async () => {
    for (const priceId of [
      'price_unknown',
      PAY.toUpperCase(),
      ` ${PAY}`,
      '__proto__',
      'constructor',
      'toString',
      'hasOwnProperty',
    ]) {
      const s = setup();
      expect(await s.checkout({ uid: UID, priceId }), priceId).toEqual({
        ok: false,
        code: 'price_not_allowed',
      });
      none(s);
    }
  });

  it('refuses any url that is not an exact allowlist entry, whatever it looks like', async () => {
    const bad = [
      'https://evil.example.test/done',
      `${OK_URL}/`,
      `${OK_URL}?next=https://evil.example.test`,
      OK_URL.toUpperCase(),
      'https://app.example.test@evil.example.test/checkout/done',
      'https://app.example.test.evil.example.test/checkout/done',
      'javascript:alert(1)',
      'http://app.example.test/checkout/done',
      '//evil.example.test/done',
    ];
    for (const successUrl of bad) {
      const s = setup();
      expect(await s.checkout({ uid: UID, priceId: PAY, successUrl }), successUrl).toEqual({
        ok: false,
        code: 'url_not_allowed',
      });
      none(s);
    }
    const s = setup();
    expect(await s.checkout({ uid: UID, priceId: PAY, cancelUrl: OK_URL })).toEqual({
      ok: false,
      code: 'url_not_allowed',
    });
    none(s);
  });

  it('checks the allowlists before it talks to Stripe or the store', async () => {
    const calls: string[] = [];
    const store: CustomerStore = {
      get: () => {
        calls.push('get');
        return Promise.resolve(undefined);
      },
      putIfAbsent: (_uid, id) => {
        calls.push('put');
        return Promise.resolve(id);
      },
    };
    const s = setup({}, { store });
    await s.checkout({ uid: UID, priceId: 'price_unknown' });
    await s.checkout({ uid: undefined, priceId: PAY });
    expect(calls).toEqual([]);
  });
});

describe('createCheckoutSession: upstream trouble never leaks', () => {
  const SECRET_LIKE = 'sk_' + 'test_' + 'ZZZZ1234ZZZZ1234ZZZZ1234';

  it('answers upstream_error, with no message, when Stripe fails to create the customer or the session', async () => {
    for (const opts of [
      { failCustomer: new Error(`bad key ${SECRET_LIKE}`) },
      { failSession: new Error(SECRET_LIKE) },
    ]) {
      const s = setup(opts);
      const result = await s.checkout({ uid: UID, priceId: PAY });
      expect(result).toEqual({ ok: false, code: 'upstream_error' });
      expect(JSON.stringify([result, s.logs])).not.toContain(SECRET_LIKE);
      expect(s.logs).toEqual([{ code: 'upstream_error', errorClass: 'Error' }]);
    }
  });

  it('answers upstream_error when the store fails and creates no session', async () => {
    const store: CustomerStore = {
      get: () => Promise.reject(new Error(SECRET_LIKE)),
      putIfAbsent: () => Promise.reject(new Error(SECRET_LIKE)),
    };
    const s = setup({}, { store });
    expect(await s.checkout({ uid: UID, priceId: PAY })).toEqual({
      ok: false,
      code: 'upstream_error',
    });
    expect(s.sessionCalls).toEqual([]);
    expect(JSON.stringify(s.logs)).not.toContain(SECRET_LIKE);
  });

  it('refuses a live-mode session and never returns its url', async () => {
    const s = setup({
      session: { url: 'https://checkout.stripe.com/c/pay/cs_live_x', livemode: true },
    });
    const result = await s.checkout({ uid: UID, priceId: PAY });
    expect(result).toEqual({ ok: false, code: 'live_mode_refused' });
    expect(s.logs).toEqual([{ code: 'live_mode_refused' }]);
  });

  it('treats a session whose livemode is missing or not exactly false as live, and refuses it', async () => {
    for (const livemode of [undefined, null, 'false', 0, 'true', {}]) {
      const s = setup({
        session: {
          url: 'https://checkout.stripe.com/c/pay/cs_test_x',
          livemode: livemode as never,
        },
      });
      expect(await s.checkout({ uid: UID, priceId: PAY })).toEqual({
        ok: false,
        code: 'live_mode_refused',
      });
      expect(s.logs).toEqual([{ code: 'live_mode_refused' }]);
    }
  });

  it('accepts a session whose livemode is exactly false', async () => {
    const s = setup({
      session: { url: 'https://checkout.stripe.com/c/pay/cs_test_x', livemode: false },
    });
    expect(await s.checkout({ uid: UID, priceId: PAY })).toEqual({
      ok: true,
      url: 'https://checkout.stripe.com/c/pay/cs_test_x',
    });
  });

  it('treats a missing or non-https session url as an upstream error', async () => {
    for (const url of [
      null,
      '',
      'http://checkout.stripe.com/x',
      'not a url',
      'javascript:alert(1)',
    ]) {
      const s = setup({ session: { url, livemode: false } });
      expect(await s.checkout({ uid: UID, priceId: PAY }), String(url)).toEqual({
        ok: false,
        code: 'upstream_error',
      });
    }
  });

  it('logs only a fixed code (and the mode on success), never a uid, price, customer, url or message', async () => {
    const s = setup();
    await s.checkout({ uid: UID, priceId: PAY });
    await s.checkout({ uid: undefined, priceId: PAY });
    await s.checkout({ uid: UID, priceId: 'price_unknown' });
    expect(s.logs).toEqual([
      { code: 'session_created', mode: 'payment' },
      { code: 'unauthenticated' },
      { code: 'price_not_allowed' },
    ]);
    const text = JSON.stringify(s.logs);
    for (const secret of [UID, PAY, 'cus_', 'checkout.stripe.com', OK_URL])
      expect(text).not.toContain(secret);
  });

  it('survives a log function that throws', async () => {
    const s = setup(
      {},
      {
        log: () => {
          throw new Error('log broke');
        },
      },
    );
    expect(await s.checkout({ uid: UID, priceId: PAY })).toEqual({
      ok: true,
      url: 'https://checkout.stripe.com/c/pay/cs_test_fake1',
    });
  });
});

describe('defineCheckoutConfig', () => {
  const base = (): CheckoutConfigInput => setup().config;

  it('accepts a good config and copies the allowlists so later edits cannot widen them', () => {
    const input = base();
    const prices: Record<string, 'payment' | 'subscription'> = { [PAY]: 'payment' };
    const urls = [OK_URL];
    const config = defineCheckoutConfig({ ...input, prices, successUrls: urls });
    prices['price_added'] = 'payment';
    urls.push('https://evil.example.test/');
    expect(Object.keys(config.prices)).toEqual([PAY]);
    expect(config.successUrls).toEqual([OK_URL]);
  });

  it('refuses empty or malformed price allowlists', () => {
    for (const prices of [
      {},
      { 'not a price': 'payment' },
      { [PAY]: 'setup' },
      { [PAY]: 'both' },
      { price_: 'payment' },
    ]) {
      expect(() => defineCheckoutConfig({ ...base(), prices: prices as never })).toThrow(TypeError);
    }
  });

  it('refuses empty or unsafe url allowlists (https only; http only for localhost; no credentials)', () => {
    for (const successUrls of [
      [],
      ['not a url'],
      ['http://app.example.test/x'],
      ['ftp://app.example.test/x'],
      ['https://user:pw@app.example.test/x'],
      ['javascript:alert(1)'],
      ['https://app.example.test/x#frag'],
    ]) {
      expect(() => defineCheckoutConfig({ ...base(), successUrls })).toThrow(TypeError);
      expect(() => defineCheckoutConfig({ ...base(), cancelUrls: successUrls })).toThrow(TypeError);
    }
    expect(() =>
      defineCheckoutConfig({
        ...base(),
        successUrls: ['http://localhost:5000/done', 'http://127.0.0.1:5000/done'],
      }),
    ).not.toThrow();
  });

  it('refuses a missing stripe client or store', () => {
    expect(() => defineCheckoutConfig({ ...base(), stripe: {} as never })).toThrow(TypeError);
    expect(() => defineCheckoutConfig({ ...base(), store: {} as never })).toThrow(TypeError);
  });

  it('makes createCheckoutSession throw at set-up, not on the first request, for a bad config', () => {
    expect(() => createCheckoutSession({ ...base(), prices: {} })).toThrow(TypeError);
  });
});

describe('createMemoryCustomerStore', () => {
  it('keeps the first customer written for a uid and answers it to every later writer', async () => {
    const store = createMemoryCustomerStore();
    expect(await store.get('u')).toBeUndefined();
    expect(await store.putIfAbsent('u', 'cus_a')).toBe('cus_a');
    expect(await store.putIfAbsent('u', 'cus_b')).toBe('cus_a');
    expect(await store.get('u')).toBe('cus_a');
    expect(await store.get('other')).toBeUndefined();
  });
});
