import Stripe from 'stripe';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createCheckoutSession,
  type CheckoutConfigInput,
} from '../../src/checkout/create-session.js';
import { STRIPE_API_VERSION, createStripeClient } from '../../src/checkout/stripe-client.js';
import { TAG_KEY, createCleanup, integrationKey, runTag } from './support.js';
import { expireRecorded, ifOwned, recordingSessions, runCustomerStore } from './own.js';

const key = integrationKey();
const DONE = 'https://example.test/done';

describe.skipIf(key === undefined)(
  'checkout with tax settings for a customer without an address, against the Stripe test API',
  () => {
    const cleanup = createCleanup();
    const tag = runTag();
    let stripe: Stripe;
    let price: string;

    beforeAll(async () => {
      stripe = new Stripe(key ?? '', { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 3 });
      const product = await stripe.products.create({
        name: `Kit test ${tag}`,
        metadata: { [TAG_KEY]: tag },
      });
      cleanup.add('archive product', () =>
        ifOwned(stripe.products, product.id, (one) =>
          stripe.products.update(one, { active: false }),
        ),
      );
      const made = await stripe.prices.create({
        product: product.id,
        currency: 'gbp',
        unit_amount: 1000,
        metadata: { [TAG_KEY]: tag },
      });
      cleanup.add('archive price', () =>
        ifOwned(stripe.prices, made.id, (one) => stripe.prices.update(one, { active: false })),
      );
      price = made.id;
    }, 120_000);

    afterAll(async () => {
      await cleanup.run();
    }, 120_000);

    const cases: readonly [string, Partial<CheckoutConfigInput>, boolean][] = [
      ['taxid', { taxIdCollection: 'optional' }, false],
      ['autotax', {}, true],
    ];

    it.each(cases)(
      'creates the session (%s)',
      async (name, over, automaticTax) => {
        const uid = `user_${tag}_${name}`;
        const customer = await stripe.customers.create({
          metadata: { [TAG_KEY]: tag, firebaseUid: uid },
        });
        cleanup.add('delete customer', () =>
          ifOwned(stripe.customers, customer.id, (one) => stripe.customers.del(one)),
        );
        const store = runCustomerStore(() => stripe);
        await store.putIfAbsent(uid, customer.id);
        const recorded = recordingSessions(createStripeClient(key));
        cleanup.add('expire own sessions', () => expireRecorded(stripe, recorded.made, uid));
        const checkout = createCheckoutSession({
          stripe: recorded.client,
          store,
          prices: { [price]: 'payment' },
          successUrls: [DONE],
          cancelUrls: [DONE],
          ...(automaticTax ? { options: { [price]: { automaticTax: true } } } : {}),
          ...over,
        });
        expect((await checkout({ uid, priceId: price })).ok).toBe(true);
      },
      120_000,
    );
  },
);
