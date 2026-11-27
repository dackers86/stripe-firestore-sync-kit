import Stripe from 'stripe';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCheckoutSession } from '../../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../../src/checkout/memory-store.js';
import { STRIPE_API_VERSION, createStripeClient } from '../../src/checkout/stripe-client.js';
import { createSubscriptionSheet } from '../../src/payment-sheet/create-subscription-sheet.js';
import { createSubscriptionSheetStripeClient } from '../../src/payment-sheet/subscription-stripe-client.js';
import { TAG_KEY, createCleanup, integrationKey, runTag } from './support.js';
import { ifOwned } from './own.js';

const key = integrationKey();

describe.skipIf(key === undefined)(
  'Checkout and the subscription payment sheet for one price, against the Stripe test API',
  () => {
    const cleanup = createCleanup();
    const tag = runTag();
    let stripe: Stripe;

    beforeAll(() => {
      stripe = new Stripe(key ?? '', { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 3 });
    });

    afterAll(async () => {
      await cleanup.run();
    }, 120_000);

    it('expires the Checkout session for the sheet, and then refuses Checkout while that payment is unpaid', async () => {
      const product = await stripe.products.create({
        name: `Kit test ${tag}`,
        metadata: { [TAG_KEY]: tag },
      });
      cleanup.add('archive product', () =>
        ifOwned(stripe.products, product.id, (one) =>
          stripe.products.update(one, { active: false }),
        ),
      );
      const price = await stripe.prices.create({
        product: product.id,
        currency: 'gbp',
        unit_amount: 1000,
        recurring: { interval: 'month' },
        metadata: { [TAG_KEY]: tag },
      });
      cleanup.add('archive price', () =>
        ifOwned(stripe.prices, price.id, (one) => stripe.prices.update(one, { active: false })),
      );
      const uid = `user_${tag}`;
      const customer = await stripe.customers.create({
        metadata: { [TAG_KEY]: tag, firebaseUid: uid },
      });
      // deleting the customer also cancels the unpaid subscription
      cleanup.add('delete customer', () =>
        ifOwned(stripe.customers, customer.id, (one) => stripe.customers.del(one)),
      );
      const store = createMemoryCustomerStore();
      await store.putIfAbsent(uid, customer.id);
      const shared = { store, prices: { [price.id]: 'subscription' as const } };
      const web = createCheckoutSession({
        ...shared,
        stripe: createStripeClient(key),
        successUrls: ['https://example.test/done'],
        cancelUrls: ['https://example.test/back'],
      });
      const app = createSubscriptionSheet({
        ...shared,
        stripe: createSubscriptionSheetStripeClient(key),
      });
      const call = { uid, priceId: price.id };

      expect((await web(call)).ok).toBe(true);
      expect((await app(call)).ok).toBe(true);
      const sessions = await stripe.checkout.sessions.list({ customer: customer.id });
      expect(sessions.data.map((session) => session.status)).toEqual(['expired']);
      expect(await web(call)).toEqual({ ok: false, code: 'payment_pending' });
      expect((await app(call)).ok).toBe(true);
      const subscriptions = await stripe.subscriptions.list({
        customer: customer.id,
        status: 'all',
      });
      expect(subscriptions.data.map((s) => s.status)).toEqual(['incomplete']);
    }, 180_000);
  },
);
