import { describe, expect, it } from 'vitest';
import {
  createCheckoutSession,
  defineCheckoutConfig,
  type CheckoutConfigInput,
} from '../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createMemoryTrialStore } from '../src/checkout/memory-trial-store.js';
import type { TrialStore } from '../src/checkout/types.js';
import { createFakeStripe, type FakeStripeOptions } from './support/fake-stripe.js';

const PAY = 'price_fakePayment1';
const SUB = 'price_fakeSubscription1';
const SUB2 = 'price_fakeSubscription2';
const OK = 'https://app.example.test/done';
const NO = 'https://app.example.test/back';

function base(extra: Partial<CheckoutConfigInput> = {}): CheckoutConfigInput {
  return {
    stripe: createFakeStripe().client,
    store: createMemoryCustomerStore(),
    trials: createMemoryTrialStore(),
    prices: { [PAY]: 'payment', [SUB]: 'subscription', [SUB2]: 'subscription' },
    options: { [SUB]: { trialDays: 14 }, [SUB2]: { trialDays: 7 } },
    successUrls: [OK],
    cancelUrls: [NO],
    ...extra,
  };
}

function setup(extra: Partial<CheckoutConfigInput> = {}, stripeOptions: FakeStripeOptions = {}) {
  const fake = createFakeStripe(stripeOptions);
  return { ...fake, checkout: createCheckoutSession(base({ stripe: fake.client, ...extra })) };
}

describe('Checkout trial days', () => {
  it('sends the configured number of trial days on the subscription, with the metadata kept', async () => {
    const t = setup();
    const result = await t.checkout({ uid: 'user_1', priceId: SUB });
    expect(result.ok).toBe(true);
    expect(t.sessionCalls[0]?.subscription_data).toEqual({
      metadata: { firebaseUid: 'user_1' },
      trial_period_days: 14,
    });
  });

  it('sends no trial for a price without the option', async () => {
    const t = setup({ options: { [SUB2]: { trialDays: 7 } } });
    await t.checkout({ uid: 'user_1', priceId: SUB });
    expect(t.sessionCalls[0]?.subscription_data).toEqual({ metadata: { firebaseUid: 'user_1' } });
  });

  it('gives a user one trial per price: the second session for the same price has none', async () => {
    const t = setup();
    await t.checkout({ uid: 'user_1', priceId: SUB });
    await t.client.checkout.sessions.expire('cs_test_fake1');
    await t.checkout({ uid: 'user_1', priceId: SUB });
    expect(t.sessionCalls[0]?.subscription_data?.trial_period_days).toBe(14);
    expect(t.sessionCalls[1]?.subscription_data).toEqual({ metadata: { firebaseUid: 'user_1' } });
  });

  it('keeps the record per user and per price', async () => {
    const t = setup();
    await t.checkout({ uid: 'user_1', priceId: SUB });
    await t.checkout({ uid: 'user_2', priceId: SUB });
    await t.checkout({ uid: 'user_1', priceId: SUB2 });
    expect(t.sessionCalls.map((c) => c.subscription_data?.trial_period_days)).toEqual([14, 14, 7]);
  });

  it('gives two calls that start at the same time one session, which has the trial', async () => {
    const t = setup({ sleep: () => Promise.resolve() });
    const [first, second] = await Promise.all([
      t.checkout({ uid: 'user_1', priceId: SUB }),
      t.checkout({ uid: 'user_1', priceId: SUB }),
    ]);
    expect(t.sessionCalls.map((c) => c.subscription_data?.trial_period_days)).toEqual([14]);
    expect(second).toEqual(first);
  });

  it('gives the trial back when Stripe rejects the session', async () => {
    const trials = createMemoryTrialStore();
    const rejected = Object.assign(new Error('bad request'), { statusCode: 400 });
    const failing = setup({ trials }, { failSession: rejected });
    expect(await failing.checkout({ uid: 'user_1', priceId: SUB })).toEqual({
      ok: false,
      code: 'upstream_rejected',
    });
    const working = setup({ trials });
    await working.checkout({ uid: 'user_1', priceId: SUB });
    expect(working.sessionCalls[0]?.subscription_data?.trial_period_days).toBe(14);
  });

  it('answers upstream_error when the trial record cannot be read, and creates no session', async () => {
    const broken: TrialStore = {
      claim: () => Promise.reject(new Error('store down')),
      releaseClaim: () => Promise.resolve(),
    };
    const t = setup({ trials: broken });
    expect(await t.checkout({ uid: 'user_1', priceId: SUB })).toEqual({
      ok: false,
      code: 'upstream_error',
    });
    expect(t.sessionCalls).toHaveLength(0);
  });

  it('never reads trial days from the request', async () => {
    const t = setup();
    await t.checkout({
      uid: 'user_1',
      priceId: SUB,
      trialDays: 365,
      trial_period_days: 365,
    } as never);
    expect(t.sessionCalls[0]?.subscription_data?.trial_period_days).toBe(14);
    const none = setup({ options: {} });
    await none.checkout({ uid: 'user_1', priceId: SUB, trialDays: 365 } as never);
    expect(none.sessionCalls[0]?.subscription_data).toEqual({
      metadata: { firebaseUid: 'user_1' },
    });
  });

  it('refuses trial days on a catalogue price sold as a payment, before anything is created', async () => {
    const fake = createFakeStripe();
    const customers = createMemoryCustomerStore();
    const checkout = createCheckoutSession(
      base({
        stripe: fake.client,
        store: customers,
        prices: { [SUB]: 'subscription' },
        catalogue: { lookup: () => Promise.resolve('payment' as const) },
        options: { price_fromCatalogue: { trialDays: 7 } },
      }),
    );
    expect(await checkout({ uid: 'user_1', priceId: 'price_fromCatalogue' })).toEqual({
      ok: false,
      code: 'invalid_price_options',
    });
    expect(fake.customerCalls).toHaveLength(0);
    expect(fake.sessionCalls).toHaveLength(0);
  });

  it('applies to a catalogue price sold as a subscription', async () => {
    const fake = createFakeStripe();
    const checkout = createCheckoutSession(
      base({
        stripe: fake.client,
        prices: { [PAY]: 'payment' },
        catalogue: { lookup: () => Promise.resolve('subscription' as const) },
        options: { price_fromCatalogue: { trialDays: 30 } },
      }),
    );
    await checkout({ uid: 'user_1', priceId: 'price_fromCatalogue' });
    expect(fake.sessionCalls[0]?.subscription_data?.trial_period_days).toBe(30);
  });
});

describe('Checkout trial days are checked when the config is defined', () => {
  it('accepts whole numbers from 1 to 730', () => {
    for (const trialDays of [1, 14, 730]) {
      expect(() => defineCheckoutConfig(base({ options: { [SUB]: { trialDays } } }))).not.toThrow();
    }
  });

  it('refuses a value that is not a whole number from 1 to 730', () => {
    for (const trialDays of [0, -1, 731, 1.5, NaN, Infinity, '14', null, true]) {
      expect(() =>
        defineCheckoutConfig(base({ options: { [SUB]: { trialDays: trialDays as never } } })),
      ).toThrow(TypeError);
    }
  });

  it('refuses trial days on a price that the allowlist sells as a payment', () => {
    expect(() => defineCheckoutConfig(base({ options: { [PAY]: { trialDays: 7 } } }))).toThrow(
      TypeError,
    );
  });

  it('refuses trial days when no trial store is given', () => {
    expect(() => defineCheckoutConfig(base({ trials: undefined as never }))).toThrow(TypeError);
  });

  it('refuses a trial store without claim and release', () => {
    expect(() => defineCheckoutConfig(base({ trials: {} as never }))).toThrow(TypeError);
  });

  it('needs no trial store when no price has trial days', () => {
    expect(() =>
      defineCheckoutConfig(base({ trials: undefined as never, options: { [SUB]: {} } })),
    ).not.toThrow();
  });
});
