import { afterEach, describe, expect, it, vi } from 'vitest';
import { answerCheckout } from '../../src/kit/checkout.js';
import { createFakeStripe, type FakeStripeOptions } from '../support/fake-stripe.js';
import { createFakeDb } from './support/fake-db.js';

// No webhook secret here: a callable function does not bind it and must work without it.
const env = {
  STRIPE_API_KEY: ['sk', 'test', 'x'.repeat(24)].join('_'),
  SUBSCRIPTION_PRICE_IDS: 'price_monthly',
  PAYMENT_PRICE_IDS: 'price_once',
  CHECKOUT_SUCCESS_URLS: 'https://app.example/done https://app.example/other',
  CHECKOUT_CANCEL_URLS: 'https://app.example/cancel',
  PORTAL_RETURN_URLS: 'https://app.example/account',
  EVENT_RETENTION_DAYS: '30',
};
const stub = (change: Record<string, string | undefined> = {}) => {
  vi.stubEnv('STRIPE_WEBHOOK_SECRET', undefined);
  for (const [name, value] of Object.entries({ ...env, ...change })) vi.stubEnv(name, value);
};
afterEach(() => {
  vi.unstubAllEnvs();
});

function setup(options: FakeStripeOptions = {}) {
  const db = createFakeDb();
  const stripe = createFakeStripe(options);
  const logs: unknown[] = [];
  const database = vi.fn(() => db);
  const checkout = vi.fn(() => Object.assign(stripe.client, { mode: 'test' as const }));
  const deps = { database, checkout, log: (entry: unknown) => logs.push(entry) };
  return { db, stripe, logs, database, checkout, deps };
}
const request = (data: unknown, uid: string | null = 'user_test_1') => ({
  data,
  ...(uid === null ? {} : { auth: { uid } }),
});
const refusal = async (run: Promise<unknown>) => {
  const error = (await run.then(
    () => {
      throw new Error('answered');
    },
    (thrown: unknown) => thrown,
  )) as { code: string; message: string; details?: unknown };
  return [error.code, error.message, error.details];
};

describe('the checkout callable of the kit', () => {
  it('answers only the Checkout address, for the signed-in user and an allowed price', async () => {
    stub();
    const { deps, stripe, db } = setup();
    const answer = await answerCheckout(request({ priceId: 'price_monthly' }), deps);
    expect(answer).toEqual({ url: 'https://checkout.stripe.com/c/pay/cs_test_fake1' });
    expect(stripe.customerCalls[0]?.params.metadata).toEqual({ firebaseUid: 'user_test_1' });
    expect(stripe.sessionCalls[0]).toMatchObject({
      mode: 'subscription',
      success_url: 'https://app.example/done',
      cancel_url: 'https://app.example/cancel',
    });
    expect([...db.docs.keys()].every((path) => path.startsWith('stripeCustomers/'))).toBe(true);
  });

  it('takes the user id from the sign-in only and the mode of each price from the settings', async () => {
    stub();
    const { deps, stripe } = setup();
    await answerCheckout(
      request({ priceId: 'price_once', uid: 'someone_else', mode: 'subscription' }),
      deps,
    );
    expect(stripe.customerCalls[0]?.params.metadata).toEqual({ firebaseUid: 'user_test_1' });
    expect(stripe.sessionCalls[0]).toMatchObject({ mode: 'payment' });
  });

  it.each([
    [{ priceId: 'price_other' }, 'failed-precondition', 'price_not_allowed'],
    [
      { priceId: 'price_once', successUrl: 'https://evil.example/x' },
      'invalid-argument',
      'url_not_allowed',
    ],
    [{ priceId: 'price_once', cancelUrl: 7 }, 'invalid-argument', 'invalid_request'],
    [null, 'invalid-argument', 'invalid_request'],
    ['price_once', 'invalid-argument', 'invalid_request'],
  ])('refuses %j as %s', async (data, code, message) => {
    stub();
    const { deps, stripe } = setup();
    expect(await refusal(answerCheckout(request(data), deps))).toEqual([code, message, undefined]);
    expect(stripe.sessionCalls).toEqual([]);
  });

  it('answers a held subscription and a failing Stripe call with their codes', async () => {
    stub();
    const failing = setup({ failSession: new Error('MARKER9f2c') });
    const answer = await refusal(answerCheckout(request({ priceId: 'price_once' }), failing.deps));
    expect(answer).toEqual(['unavailable', 'upstream_error', undefined]);
    expect(JSON.stringify(failing.logs)).not.toContain('MARKER');
  });

  it('answers already_subscribed with the status of the held subscription in the error details', async () => {
    stub();
    for (const status of ['active', 'past_due']) {
      const held = setup({ subscriptions: [{ status }] });
      const answer = await refusal(
        answerCheckout(request({ priceId: 'price_monthly' }), held.deps),
      );
      expect(answer, status).toEqual(['failed-precondition', 'already_subscribed', { status }]);
    }
  });

  it('adds no details to a refusal that is not about a held subscription', async () => {
    stub();
    const answer = await refusal(answerCheckout(request({ priceId: 'price_other' }), setup().deps));
    expect(answer).toEqual(['failed-precondition', 'price_not_allowed', undefined]);
  });

  it('answers a request Stripe refused with failed-precondition and a fixed code', async () => {
    stub();
    const refused = Object.assign(new Error('MARKER4d1e'), {
      statusCode: 401,
      type: 'StripeAuthenticationError',
    });
    const failing = setup({ failSession: refused });
    const answer = await refusal(answerCheckout(request({ priceId: 'price_once' }), failing.deps));
    expect(answer).toEqual(['failed-precondition', 'upstream_rejected', undefined]);
    expect(JSON.stringify(failing.logs)).not.toContain('MARKER');
  });

  it('with App Check on, refuses a call without a token and touches nothing; with one, answers', async () => {
    stub({ ENFORCE_APP_CHECK: 'on' });
    const { deps, database, checkout } = setup();
    expect(await refusal(answerCheckout(request({ priceId: 'price_once' }), deps))).toEqual([
      'unauthenticated',
      'unauthenticated',
      undefined,
    ]);
    expect([database.mock.calls.length, checkout.mock.calls.length]).toEqual([0, 0]);
    const verified = { ...request({ priceId: 'price_once' }), app: { appId: 'made-up' } };
    await expect(answerCheckout(verified, deps)).resolves.toHaveProperty('url');
  });

  it('refuses a caller who is not signed in before anything is read or opened', async () => {
    stub({ STRIPE_API_KEY: undefined });
    const { deps, database, checkout, logs } = setup();
    expect(await refusal(answerCheckout(request({ priceId: 'price_once' }, null), deps))).toEqual([
      'unauthenticated',
      'unauthenticated',
      undefined,
    ]);
    expect([database.mock.calls.length, checkout.mock.calls.length, logs.length]).toEqual([
      0, 0, 0,
    ]);
  });

  it.each([
    ['STRIPE_API_KEY', undefined],
    ['SUBSCRIPTION_PRICE_IDS', 'MARKER9f2c'],
    ['CHECKOUT_SUCCESS_URLS', undefined],
    ['EVENT_RETENTION_DAYS', '0'],
  ])(
    'answers the fixed error without naming %s, logs its name, and touches nothing',
    async (name, value) => {
      stub({ [name]: value });
      const { deps, database, checkout, logs } = setup();
      const answer = await refusal(answerCheckout(request({ priceId: 'price_once' }), deps));
      expect(answer).toEqual(['failed-precondition', 'misconfigured', undefined]);
      expect(JSON.stringify(answer)).not.toContain(name);
      expect(logs).toEqual([{ code: 'misconfigured', setting: name }]);
      expect([database.mock.calls.length, checkout.mock.calls.length]).toEqual([0, 0]);
      expect(JSON.stringify([answer, logs])).not.toContain('MARKER');
    },
  );
});

describe('the checkout switches for automatic tax and promotion codes', () => {
  it('sends neither option when both switches are unset', async () => {
    stub();
    const { deps, stripe } = setup();
    await answerCheckout(request({ priceId: 'price_monthly' }), deps);
    expect(stripe.sessionCalls[0]).not.toHaveProperty('automatic_tax');
    expect(stripe.sessionCalls[0]).not.toHaveProperty('allow_promotion_codes');
  });

  it('asks Stripe for automatic tax on a subscription price when AUTOMATIC_TAX is on', async () => {
    stub({ AUTOMATIC_TAX: 'on' });
    const { deps, stripe } = setup();
    await answerCheckout(request({ priceId: 'price_monthly' }), deps);
    expect(stripe.sessionCalls[0]).toMatchObject({ automatic_tax: { enabled: true } });
    expect(stripe.sessionCalls[0]).not.toHaveProperty('allow_promotion_codes');
  });

  it('asks Stripe for automatic tax on a one-off price too when AUTOMATIC_TAX is on', async () => {
    stub({ AUTOMATIC_TAX: 'on' });
    const { deps, stripe } = setup();
    await answerCheckout(request({ priceId: 'price_once' }), deps);
    expect(stripe.sessionCalls[0]).toMatchObject({
      mode: 'payment',
      automatic_tax: { enabled: true },
    });
  });

  it('lets the buyer enter a promotion code when ALLOW_PROMOTION_CODES is on', async () => {
    stub({ ALLOW_PROMOTION_CODES: 'on' });
    const { deps, stripe } = setup();
    await answerCheckout(request({ priceId: 'price_once' }), deps);
    expect(stripe.sessionCalls[0]).toMatchObject({ allow_promotion_codes: true });
    expect(stripe.sessionCalls[0]).not.toHaveProperty('automatic_tax');
  });

  it('refuses another value as misconfigured before any Stripe call, and names the setting only in the log', async () => {
    stub({ AUTOMATIC_TAX: 'yes' });
    const { deps, stripe, checkout, logs } = setup();
    expect(await refusal(answerCheckout(request({ priceId: 'price_once' }), deps))).toEqual([
      'failed-precondition',
      'misconfigured',
      undefined,
    ]);
    expect([checkout.mock.calls.length, stripe.sessionCalls.length]).toEqual([0, 0]);
    expect(logs).toContainEqual({ code: 'misconfigured', setting: 'AUTOMATIC_TAX' });
  });
});
