import { describe, expect, it } from 'vitest';
import {
  createCheckoutSession,
  defineCheckoutConfig,
  type CheckoutConfigInput,
} from '../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createMemoryTrialStore } from '../src/checkout/memory-trial-store.js';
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

describe('trial without a card', () => {
  const options = { [SUB]: { trialDays: 7, trialWithoutCard: 'pause' } } as const;
  const trial = () => ({
    options,
    trials: createMemoryTrialStore(),
    sleep: () => Promise.resolve(),
  });

  it('asks for a card only if required and says how the trial ends', async () => {
    for (const ending of ['cancel', 'pause'] as const) {
      const t = setup({
        ...trial(),
        options: { [SUB]: { trialDays: 7, trialWithoutCard: ending } },
      });
      await t.checkout({ uid: 'user_1', priceId: SUB });
      expect(t.sessionCalls[0]).toMatchObject({
        payment_method_collection: 'if_required',
        subscription_data: {
          trial_period_days: 7,
          trial_settings: { end_behavior: { missing_payment_method: ending } },
        },
      });
    }
  });

  it('asks for a card as usual once the user has had the trial', async () => {
    const t = setup(trial());
    await t.checkout({ uid: 'user_1', priceId: SUB });
    t.pay('cs_test_fake1', 'canceled');
    await t.checkout({ uid: 'user_1', priceId: SUB });
    expect(t.sessionCalls[1]).not.toHaveProperty('payment_method_collection');
    expect(t.sessionCalls[1]?.subscription_data).not.toHaveProperty('trial_settings');
    expect(t.sessionCalls[1]?.subscription_data).not.toHaveProperty('trial_period_days');
  });

  it('is not the same request as a trial with a card, so the open session is replaced', async () => {
    const fake = createFakeStripe({ clock: () => 0 });
    const trials = createMemoryTrialStore();
    const store = createMemoryCustomerStore();
    const run = (withoutCard: boolean) =>
      createCheckoutSession(
        base({
          stripe: fake.client,
          store,
          trials,
          now: () => 3_600_000, // an hour after the fake made the first session
          sleep: () => Promise.resolve(),
          options: {
            [SUB]: { trialDays: 7, ...(withoutCard ? { trialWithoutCard: 'cancel' } : {}) },
          },
        }),
      )({ uid: 'user_1', priceId: SUB });
    const first = await run(false);
    const second = await run(true);
    expect(second).not.toEqual(first);
    expect(fake.open()).toHaveLength(1);
    expect(fake.sessionCalls[1]).toMatchObject({ payment_method_collection: 'if_required' });
  });

  it('refuses it without trialDays or with another ending', () => {
    for (const option of [
      { trialWithoutCard: 'cancel' },
      { trialDays: 7, trialWithoutCard: 'create_invoice' },
      { trialDays: 7, trialWithoutCard: true },
    ]) {
      expect(() =>
        defineCheckoutConfig(
          base({ trials: createMemoryTrialStore(), options: { [SUB]: option as never } }),
        ),
      ).toThrow(TypeError);
    }
  });
});
