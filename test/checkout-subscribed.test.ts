import { describe, expect, it } from 'vitest';
import {
  createCheckoutSession,
  defineCheckoutConfig,
  type CheckoutConfigInput,
} from '../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createMemoryTrialStore } from '../src/checkout/memory-trial-store.js';
import { createFakeStripe, type FakeStripeOptions } from './support/fake-stripe.js';

const PAY = 'price_fakePayment1';
const SUB = 'price_fakeSubscription1';
const OK = 'https://app.example.test/done';
const NO = 'https://app.example.test/back';

async function setup(
  stripeOptions: FakeStripeOptions = {},
  extra: Partial<CheckoutConfigInput> = {},
  existingCustomer = true,
) {
  const fake = createFakeStripe(stripeOptions);
  const store = createMemoryCustomerStore();
  if (existingCustomer) await store.putIfAbsent('user_1', 'cus_existing');
  const trials = createMemoryTrialStore();
  const checkout = createCheckoutSession({
    stripe: fake.client,
    store,
    trials,
    prices: { [PAY]: 'payment', [SUB]: 'subscription' },
    options: { [SUB]: { trialDays: 14 } },
    successUrls: [OK],
    cancelUrls: [NO],
    ...extra,
  });
  return { ...fake, store, trials, checkout };
}

describe('Checkout refuses a second subscription to the same price', () => {
  it('refuses with already_subscribed, creates no session and uses up no trial, when the user holds an active subscription', async () => {
    const t = await setup({ subscriptions: [{ status: 'active' }] });
    expect(await t.checkout({ uid: 'user_1', priceId: SUB })).toEqual({
      ok: false,
      code: 'already_subscribed',
      status: 'active',
    });
    expect(t.sessionCalls).toHaveLength(0);
    expect(await t.trials.claim('user_1', SUB, 'claim_test')).toBe(true); // the refusal did not claim the trial
    expect(t.subscriptionCalls).toEqual([{ customer: 'cus_existing', price: SUB }]);
  });

  it('treats active, trialing, past due, unpaid and paused subscriptions as held', async () => {
    for (const status of ['active', 'trialing', 'past_due', 'unpaid', 'paused']) {
      const t = await setup({ subscriptions: [{ status }] });
      expect((await t.checkout({ uid: 'user_1', priceId: SUB })).ok, status).toBe(false);
    }
  });

  it('says which status the held subscription has, so an app can tell a healthy one from a failing payment', async () => {
    for (const status of ['active', 'trialing', 'past_due', 'unpaid', 'paused']) {
      const t = await setup({ subscriptions: [{ status }] });
      expect(await t.checkout({ uid: 'user_1', priceId: SUB }), status).toEqual({
        ok: false,
        code: 'already_subscribed',
        status,
      });
    }
  });

  it('adds no status to a refusal of another kind', async () => {
    const t = await setup({ subscriptions: [{ status: 'incomplete' }] });
    expect(await t.checkout({ uid: 'user_1', priceId: SUB })).toEqual({
      ok: false,
      code: 'payment_pending',
    });
  });

  it('answers payment_pending while a subscription waits for its first payment', async () => {
    const t = await setup({ subscriptions: [{ status: 'incomplete' }] });
    expect(await t.checkout({ uid: 'user_1', priceId: SUB })).toEqual({
      ok: false,
      code: 'payment_pending',
    });
    expect(t.sessionCalls).toHaveLength(0);
    expect(await t.trials.claim('user_1', SUB, 'claim_test')).toBe(true);
  });

  it('lets a user buy again after a cancelled or an expired attempt', async () => {
    for (const status of ['canceled', 'incomplete_expired']) {
      const t = await setup({ subscriptions: [{ status }] });
      expect((await t.checkout({ uid: 'user_1', priceId: SUB })).ok, status).toBe(true);
    }
  });

  it('refuses when any one of several subscriptions is held', async () => {
    const t = await setup({ subscriptions: [{ status: 'canceled' }, { status: 'active' }] });
    expect(await t.checkout({ uid: 'user_1', priceId: SUB })).toMatchObject({
      ok: false,
      code: 'already_subscribed',
    });
  });

  it('asks only about the price being bought: not for a one-off payment, and for a new customer only after making the session', async () => {
    const pay = await setup({ subscriptions: [{ status: 'active' }] });
    expect((await pay.checkout({ uid: 'user_1', priceId: PAY })).ok).toBe(true);
    expect(pay.subscriptionCalls).toEqual([]);
    const fresh = await setup({}, {}, false);
    expect((await fresh.checkout({ uid: 'user_1', priceId: SUB })).ok).toBe(true);
    // a customer made a moment ago holds nothing before the session; afterwards Stripe is read once more
    expect(fresh.subscriptionCalls).toEqual([
      { customer: expect.any(String) as string, price: SUB },
    ]);
  });

  it('answers upstream_error, and creates no session and claims no trial, when Stripe cannot list the subscriptions', async () => {
    const t = await setup({ failSubscriptions: new Error('network down') });
    expect(await t.checkout({ uid: 'user_1', priceId: SUB })).toEqual({
      ok: false,
      code: 'upstream_error',
    });
    expect(t.sessionCalls).toHaveLength(0);
    expect(await t.trials.claim('user_1', SUB, 'claim_test')).toBe(true);
  });

  it('applies to a catalogue price sold as a subscription, and logs the fixed code only', async () => {
    const logs: { code: string }[] = [];
    const t = await setup(
      { subscriptions: [{ status: 'trialing' }] },
      {
        prices: { [PAY]: 'payment' },
        catalogue: { lookup: () => Promise.resolve('subscription' as const) },
        options: {},
        log: (e) => logs.push(e),
      },
    );
    expect(await t.checkout({ uid: 'user_1', priceId: 'price_fromCatalogue' })).toEqual({
      ok: false,
      code: 'already_subscribed',
      status: 'trialing',
    });
    expect(logs).toEqual([{ code: 'already_subscribed' }]);
  });

  it('is part of the client the config needs', () => {
    const fake = createFakeStripe();
    const withoutList = { customers: fake.client.customers, checkout: fake.client.checkout };
    const base: CheckoutConfigInput = {
      stripe: fake.client,
      store: createMemoryCustomerStore(),
      prices: { [SUB]: 'subscription' },
      successUrls: [OK],
      cancelUrls: [NO],
    };
    expect(() => defineCheckoutConfig(base)).not.toThrow();
    expect(() => defineCheckoutConfig({ ...base, stripe: withoutList as never })).toThrow(
      TypeError,
    );
  });
});
