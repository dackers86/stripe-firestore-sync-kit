import { describe, expect, it } from 'vitest';
import {
  createEmbeddedCheckoutSession,
  type EmbeddedCheckoutConfigInput,
} from '../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createFakeStripe, type FakeStripeOptions } from './support/fake-stripe.js';

const PAY = 'price_fakePayment1';
const SUB = 'price_fakeSubscription1';
const BACK = 'https://app.example.test/return?session_id={CHECKOUT_SESSION_ID}';
const embedded = { url: null, livemode: false, client_secret: 'cs_test_fake1_secret_fake' };

function setup(
  extra: Partial<EmbeddedCheckoutConfigInput> = {},
  fakeOptions: FakeStripeOptions = { session: embedded },
) {
  const fake = createFakeStripe(fakeOptions);
  const config: EmbeddedCheckoutConfigInput = {
    stripe: fake.client,
    store: createMemoryCustomerStore(),
    prices: { [PAY]: 'payment', [SUB]: 'subscription' },
    returnUrls: [BACK],
    sleep: () => Promise.resolve(),
    ...extra,
  };
  return { ...fake, checkout: createEmbeddedCheckoutSession(config) };
}

describe('embedded Checkout', () => {
  it('makes an embedded session with the return url and answers only its client secret', async () => {
    for (const priceId of [PAY, SUB]) {
      const t = setup();
      await expect(t.checkout({ uid: 'user_1', priceId })).resolves.toEqual({
        ok: true,
        clientSecret: embedded.client_secret,
      });
      expect(t.sessionCalls[0]).toMatchObject({ ui_mode: 'embedded_page', return_url: BACK });
      expect(t.sessionCalls[0]).not.toHaveProperty('success_url');
      expect(t.sessionCalls[0]).not.toHaveProperty('cancel_url');
    }
  });

  it('hands the open session of a subscription out again', async () => {
    const t = setup();
    const first = await t.checkout({ uid: 'user_1', priceId: SUB });
    const second = await t.checkout({ uid: 'user_1', priceId: SUB });
    expect(second).toEqual(first);
    expect(t.sessions).toHaveLength(1);
  });

  it('takes a return url from the allowlist only', async () => {
    const t = setup();
    await expect(
      t.checkout({ uid: 'user_1', priceId: PAY, returnUrl: 'https://other.example.test/' }),
    ).resolves.toEqual({ ok: false, code: 'url_not_allowed' });
    await expect(t.checkout({ uid: 'user_1', priceId: PAY, returnUrl: 1 })).resolves.toEqual({
      ok: false,
      code: 'invalid_request',
    });
    expect(t.sessionCalls).toHaveLength(0);
    expect(() => setup({ returnUrls: [] })).toThrow(TypeError);
  });

  it('refuses a url that is not text before it looks at the price', async () => {
    const t = setup();
    await expect(
      t.checkout({ uid: 'user_1', priceId: 'price_fakeUnknown1', returnUrl: 1 }),
    ).resolves.toEqual({ ok: false, code: 'invalid_request' });
  });

  it('answers upstream_error when Stripe gives no client secret', async () => {
    const t = setup({}, { session: { url: null, livemode: false } });
    await expect(t.checkout({ uid: 'user_1', priceId: PAY })).resolves.toEqual({
      ok: false,
      code: 'upstream_error',
    });
  });
});
