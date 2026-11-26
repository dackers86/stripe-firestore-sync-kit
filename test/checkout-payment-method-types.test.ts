import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createCheckoutSession, type CheckoutConfigInput } from '../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createMemoryTrialStore } from '../src/checkout/memory-trial-store.js';
import { createStripeClient } from '../src/checkout/stripe-client.js';
import { createFakeStripe } from './support/fake-stripe.js';
import { resetSdk, sdk } from './support/fake-stripe-sdk.js';

vi.mock('stripe', async () => ({
  default: (await import('./support/fake-stripe-sdk.js')).FakeStripe,
}));

// Key-shaped values are built at run time so that no file contains one.
const TEST_KEY = 'sk_' + 'test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';
const PAY = 'price_fakePayment1';
const SUB = 'price_fakeSubscription1';

/** Every option that adds a session parameter, so that none of them brings the parameter in. */
const EVERY_OPTION: Partial<CheckoutConfigInput> = {
  taxIdCollection: 'if_supported',
  quantities: { [PAY]: 2, [SUB]: 3 },
  options: {
    [PAY]: {
      automaticTax: true,
      allowPromotionCodes: true,
      billingAddressCollection: 'required',
      saveAddressToCustomer: true,
    },
    [SUB]: { trialDays: 14, allowPromotionCodes: true },
  },
};

function config(extra: Partial<CheckoutConfigInput> = {}): CheckoutConfigInput {
  return {
    stripe: createFakeStripe().client,
    store: createMemoryCustomerStore(),
    trials: createMemoryTrialStore(),
    prices: { [PAY]: 'payment', [SUB]: 'subscription' },
    successUrls: ['https://app.example.test/done'],
    cancelUrls: ['https://app.example.test/back'],
    ...extra,
  };
}

beforeEach(resetSdk);

describe('a Checkout session request never carries payment_method_types', () => {
  for (const [name, extra] of [
    ['with no options', {}],
    ['with every option', EVERY_OPTION],
  ] as const) {
    it(`is absent for a payment price and for a subscription price, ${name}`, async () => {
      const fake = createFakeStripe();
      const checkout = createCheckoutSession(config({ ...extra, stripe: fake.client }));
      for (const priceId of [PAY, SUB]) {
        expect((await checkout({ uid: 'user_1', priceId })).ok).toBe(true);
      }
      expect(fake.sessionCalls.map((call) => call.mode)).toEqual(['payment', 'subscription']);
      for (const call of fake.sessionCalls) {
        expect(call).not.toHaveProperty('payment_method_types');
      }
    });
  }

  it('is not taken from the request', async () => {
    const fake = createFakeStripe();
    const checkout = createCheckoutSession(config({ stripe: fake.client }));
    for (const priceId of [PAY, SUB]) {
      await checkout({ uid: 'user_1', priceId, payment_method_types: ['card'] } as never);
    }
    expect(fake.sessionCalls).toHaveLength(2);
    for (const call of fake.sessionCalls) expect(call).not.toHaveProperty('payment_method_types');
  });

  it('is not added by the client that calls Stripe in test mode, for either mode', async () => {
    const made: object[] = [];
    const create = vi.fn((params: { metadata: object }) => {
      const session = {
        id: `cs_test_fake${String(made.length + 1)}`,
        url: 'https://checkout.stripe.com/c/pay/cs_test_fake1',
        livemode: false,
        status: 'open',
        created: 1,
        metadata: params.metadata,
        subscription: null,
      };
      made.push(session);
      return Promise.resolve(session);
    });
    const pages = (found: () => object[]) => () => ({
      autoPagingToArray: () => Promise.resolve(found()),
    });
    sdk.resources['customers'] = { create: vi.fn().mockResolvedValue({ id: 'cus_fake1' }) };
    sdk.resources['subscriptions'] = { list: pages(() => []) };
    sdk.resources['checkout'] = { sessions: { create, list: pages(() => made) } };
    const checkout = createCheckoutSession(
      config({ ...EVERY_OPTION, stripe: createStripeClient(TEST_KEY) }),
    );
    for (const priceId of [PAY, SUB]) {
      expect((await checkout({ uid: 'user_1', priceId })).ok).toBe(true);
    }
    expect(create).toHaveBeenCalledTimes(2);
    for (const [params] of create.mock.calls) {
      expect(params).not.toHaveProperty('payment_method_types');
    }
  });
});
