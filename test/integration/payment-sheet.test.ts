import Stripe from 'stripe';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STRIPE_API_VERSION } from '../../src/checkout/stripe-client.js';
import { createMemoryCustomerStore } from '../../src/checkout/memory-store.js';
import { createPaymentSheet } from '../../src/payment-sheet/create-payment-sheet.js';
import { createPaymentSheetStripeClient } from '../../src/payment-sheet/stripe-client.js';
import { TAG_KEY, createCleanup, integrationKey, runTag } from './support.js';
import { belongsTo, claim, ifOwned, madeFor } from './own.js';

const key = integrationKey();

// The payment sheet function against the Stripe TEST API, through the kit's own client wrapper. The test asserts the shape of what is returned and
// what Stripe holds for it, never a secret value; it cancels the payment intent and deletes what it created.
describe.skipIf(key === undefined)('payment sheet function: Stripe test API', () => {
  const cleanup = createCleanup();
  const tag = runTag();
  const AMOUNT = 1250;
  let stripe: Stripe;
  let priceId: string;
  let sheet: ReturnType<typeof createPaymentSheet>;
  const store = createMemoryCustomerStore();

  beforeAll(async () => {
    stripe = new Stripe(key ?? '', { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 3 });
    const product = await stripe.products.create({
      name: `kit integration payment sheet ${tag}`,
      metadata: { [TAG_KEY]: tag },
    });
    cleanup.add('archive product', () =>
      ifOwned(stripe.products, product.id, (one) => stripe.products.update(one, { active: false })),
    );
    const price = await stripe.prices.create({
      product: product.id,
      unit_amount: AMOUNT,
      currency: 'gbp',
      metadata: { [TAG_KEY]: tag },
    });
    cleanup.add('archive price', () =>
      ifOwned(stripe.prices, price.id, (one) => stripe.prices.update(one, { active: false })),
    );
    priceId = price.id;
    sheet = createPaymentSheet({
      stripe: createPaymentSheetStripeClient(key),
      store,
      prices: { [priceId]: 'payment' },
      quantities: { [priceId]: 2 },
    });
  });

  afterAll(async () => {
    await cleanup.run();
  });

  it('creates the customer, the ephemeral key and the payment intent, and returns only their three values', async () => {
    const uid = `user_${tag}`;
    const result = await sheet({ uid, priceId });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(Object.keys(result).sort()).toEqual([
      'clientSecret',
      'customerId',
      'ephemeralKeySecret',
      'ok',
    ]);
    // The function made this customer for this test's own user id: it is tagged on that proof, and its removal registered before anything else.
    cleanup.add('delete customer', () =>
      ifOwned(stripe.customers, result.customerId, (one) => stripe.customers.del(one)),
    );
    await claim(stripe.customers, result.customerId, madeFor(uid));
    // The shapes are checked as booleans so that a failing run prints no part of a secret.
    expect(/^cus_[A-Za-z0-9]+$/.test(result.customerId)).toBe(true);
    expect(/^ek_test_[A-Za-z0-9_-]+$/.test(result.ephemeralKeySecret)).toBe(true);
    expect(/^pi_[A-Za-z0-9]+_secret_[A-Za-z0-9]+$/.test(result.clientSecret)).toBe(true);
    expect(await store.get(uid)).toBe(result.customerId);

    // What Stripe holds for the intent: the amount is the price times the server quantity, the customer is the user's own, and nothing was paid.
    const intentId = result.clientSecret.split('_secret_')[0] ?? '';
    cleanup.add('cancel payment intent', async () => {
      const intent = await stripe.paymentIntents.retrieve(intentId);
      if (intent.status !== 'canceled')
        await stripe.paymentIntents.cancel(
          await claim(stripe.paymentIntents, intentId, belongsTo(result.customerId)),
        );
    });
    const intent = await stripe.paymentIntents.retrieve(intentId);
    expect(intent.amount).toBe(AMOUNT * 2);
    expect(intent.currency).toBe('gbp');
    expect(intent.customer).toBe(result.customerId);
    expect(intent.livemode).toBe(false);
    expect(intent.status).toBe('requires_payment_method');
    expect(intent.metadata['firebaseUid']).toBe(uid);

    const customer = await stripe.customers.retrieve(result.customerId);
    expect('deleted' in customer && customer.deleted).toBe(false);
    expect('metadata' in customer && customer.metadata['firebaseUid']).toBe(uid);
  });

  it('reuses the customer of the same user on the next call and makes a new payment intent', async () => {
    const uid = `user_${tag}`;
    const known = await store.get(uid);
    expect(known).toBeDefined();
    const again = await sheet({ uid, priceId });
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    const intentId = again.clientSecret.split('_secret_')[0] ?? '';
    cleanup.add('cancel second payment intent', async () =>
      stripe.paymentIntents.cancel(
        await claim(stripe.paymentIntents, intentId, belongsTo(again.customerId)),
      ),
    );
    expect(again.customerId).toBe(known);
  });

  it('refuses a price that is not on the allowlist without creating anything for the user', async () => {
    const other = `user_other_${tag}`;
    const refused = await sheet({ uid: other, priceId: 'price_notlisted1' });
    expect(refused).toEqual({ ok: false, code: 'price_not_allowed' });
    expect(await store.get(other)).toBeUndefined();
  });
});
