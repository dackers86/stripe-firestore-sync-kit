import { describe, expect, it, vi } from 'vitest';
import { beforeEach } from 'vitest';
import { createMemoryTrialStore } from '../src/checkout/memory-trial-store.js';
import { defineSubscriptionSheetConfig } from '../src/payment-sheet/create-subscription-sheet.js';
import { subscriptionIdempotencyKey } from '../src/payment-sheet/subscription-key.js';
import { createSubscriptionSheetStripeClient } from '../src/payment-sheet/subscription-stripe-client.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createFakeSubscriptionSheetStripe } from './support/fake-subscription-sheet-stripe.js';
import { resetSdk, sdk } from './support/fake-stripe-sdk.js';
import { NOW, PRICE, UID, setupSheet as setup } from './support/subscription-sheet-setup.js';

vi.mock('stripe', async () => ({
  default: (await import('./support/fake-stripe-sdk.js')).FakeStripe,
}));

const TEST_KEY = 'sk_' + 'test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';

beforeEach(resetSdk);

const noAddress = () =>
  Object.assign(new Error('no address'), {
    statusCode: 400,
    code: 'customer_tax_location_invalid',
  });

describe('createSubscriptionSheet: automaticTax', () => {
  it('sends no tax setting when it is off or not set', async () => {
    for (const extra of [{}, { automaticTax: false }]) {
      const { fake, sheet } = setup({}, extra);
      expect(await sheet({ uid: UID, priceId: PRICE })).toMatchObject({ ok: true });
      expect(fake.createCalls[0]?.params).not.toHaveProperty('automatic_tax');
    }
  });

  it('creates the subscription with automatic tax enabled when it is on', async () => {
    const { fake, sheet } = setup({}, { automaticTax: true });
    expect(await sheet({ uid: UID, priceId: PRICE })).toMatchObject({ ok: true });
    expect(fake.createCalls[0]?.params.automatic_tax).toEqual({ enabled: true });
  });

  it('refuses a customer without an address Stripe can tax, and leaves no trial claim taken', async () => {
    const trials = createMemoryTrialStore();
    const { sheet } = setup(
      { failCreate: noAddress() },
      { automaticTax: true, trialDays: { [PRICE]: 14 }, trials },
    );
    expect(await sheet({ uid: UID, priceId: PRICE })).toEqual({
      ok: false,
      code: 'tax_location_invalid',
    });
    expect(await trials.claim(UID, PRICE, 'claim_test')).toBe(true);
  });

  it('answers the plain rejection when tax is off, even for the same Stripe answer', async () => {
    const { sheet } = setup({ failCreate: noAddress() });
    expect(await sheet({ uid: UID, priceId: PRICE })).toEqual({
      ok: false,
      code: 'upstream_rejected',
    });
  });

  it('keeps other failures as they are with tax on', async () => {
    const rejected = setup(
      { failCreate: Object.assign(new Error('bad'), { statusCode: 400 }) },
      { automaticTax: true },
    );
    expect(await rejected.sheet({ uid: UID, priceId: PRICE })).toEqual({
      ok: false,
      code: 'upstream_rejected',
    });
    const down = setup({ failCreate: new Error('down') }, { automaticTax: true });
    expect(await down.sheet({ uid: UID, priceId: PRICE })).toEqual({
      ok: false,
      code: 'upstream_error',
    });
  });

  it('keeps the idempotency key as it was when tax is off, and changes it when tax is on', () => {
    const off = subscriptionIdempotencyKey(UID, PRICE, NOW, [], false, 'cus_1');
    expect(subscriptionIdempotencyKey(UID, PRICE, NOW, [], false, 'cus_1', false)).toBe(off);
    expect(subscriptionIdempotencyKey(UID, PRICE, NOW, [], false, 'cus_1', true)).not.toBe(off);
  });

  it('refuses a setting that is not true or false', () => {
    const base = {
      stripe: createFakeSubscriptionSheetStripe().client,
      store: createMemoryCustomerStore(),
      prices: { [PRICE]: 'subscription' as const },
    };
    expect(defineSubscriptionSheetConfig({ ...base, automaticTax: true }).automaticTax).toBe(true);
    for (const bad of ['true', 1, null]) {
      expect(() => defineSubscriptionSheetConfig({ ...base, automaticTax: bad as never })).toThrow(
        /automaticTax/,
      );
    }
  });
});

describe('createSubscriptionSheetStripeClient: automatic tax', () => {
  const params = {
    customer: 'cus_fake1',
    items: [{ price: 'price_fake1', quantity: 1 }],
    payment_behavior: 'default_incomplete' as const,
    payment_settings: { save_default_payment_method: 'on_subscription' as const },
    metadata: { firebaseUid: 'uid-1' },
  };
  const made = {
    id: 'sub_fake1',
    status: 'incomplete',
    livemode: false,
    customer: 'cus_fake1',
    items: { data: [{ price: { id: 'price_fake1' } }] },
    metadata: { firebaseUid: 'uid-1' },
    latest_invoice: {
      confirmation_secret: { client_secret: 'pi_x_secret_y', type: 'payment_intent' },
    },
    pending_setup_intent: null,
    lastResponse: { headers: {} },
  };

  it('sends automatic_tax only when it is given', async () => {
    const create = vi.fn().mockResolvedValue(made);
    sdk.resources['subscriptions'] = { create };
    const client = createSubscriptionSheetStripeClient(TEST_KEY);
    await client.subscriptions.create(params, { idempotencyKey: 'a' });
    await client.subscriptions.create(
      { ...params, automatic_tax: { enabled: true } },
      { idempotencyKey: 'b' },
    );
    expect(create.mock.calls[0]?.[0]).not.toHaveProperty('automatic_tax');
    expect(create.mock.calls[1]?.[0]).toMatchObject({ automatic_tax: { enabled: true } });
  });
});
