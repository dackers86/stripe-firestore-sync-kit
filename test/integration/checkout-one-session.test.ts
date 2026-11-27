import Stripe from 'stripe';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createCheckoutSession,
  type CheckoutConfigInput,
} from '../../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../../src/checkout/memory-store.js';
import { createMemoryTrialStore } from '../../src/checkout/memory-trial-store.js';
import { STRIPE_API_VERSION, createStripeClient } from '../../src/checkout/stripe-client.js';
import { TAG_KEY, createCleanup, integrationKey, runTag } from './support.js';
import { ifOwned } from './own.js';

const key = integrationKey();
const DONE = 'https://example.test/done';
const APP = 'https://example.test/app';

describe.skipIf(key === undefined)(
  'checkout: one open session per user and subscription price, against the Stripe test API',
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
        recurring: { interval: 'month' },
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

    /** A user with a tagged customer of its own, deleted at the end (which also ends its open sessions). */
    async function user(name: string, over: Partial<CheckoutConfigInput> = {}) {
      const uid = `user_${tag}_${name}`;
      const customer = await stripe.customers.create({
        metadata: { [TAG_KEY]: tag, firebaseUid: uid },
      });
      cleanup.add('delete customer', () =>
        ifOwned(stripe.customers, customer.id, (one) => stripe.customers.del(one)),
      );
      const store = createMemoryCustomerStore();
      await store.putIfAbsent(uid, customer.id);
      let ahead = 0;
      const checkout = createCheckoutSession({
        stripe: createStripeClient(key),
        store,
        prices: { [price]: 'subscription' },
        successUrls: [DONE, APP],
        cancelUrls: [DONE],
        now: () => Date.now() + ahead,
        ...over,
      });
      return {
        buy: (successUrl = DONE) => checkout({ uid, priceId: price, successUrl }),
        aMinuteLater: () => {
          ahead = 61_000;
        },
        sessions: async () =>
          (await stripe.checkout.sessions.list({ customer: customer.id, limit: 100 })).data,
      };
    }

    it('hands the same session out again, refuses a quick change, then replaces it with the trial', async () => {
      const trials = createMemoryTrialStore();
      const t = await user('one', { trials, options: { [price]: { trialDays: 7 } } });
      const first = await t.buy();
      expect(first.ok).toBe(true);
      expect(await t.buy()).toEqual(first);
      expect(await t.buy(APP)).toEqual({ ok: false, code: 'session_conflict' });
      t.aMinuteLater();
      const replaced = await t.buy(APP);
      expect(replaced.ok).toBe(true);
      expect(replaced).not.toEqual(first);
      const all = await t.sessions();
      const open = all.filter((session) => session.status === 'open');
      const old = all.filter((session) => session.status === 'expired');
      expect([open.length, old.length]).toEqual([1, 1]);
      expect(open[0]?.metadata?.['trialPriceId']).toBe(price);
      expect(old[0]?.metadata?.['trialPriceId'] ?? '').toBe('');
    }, 120_000);

    it('leaves at most one open session when calls race, and hands out only that one', async () => {
      const t = await user('race');
      const results = await Promise.all([t.buy(), t.buy(), t.buy(APP)]);
      const open = (await t.sessions()).filter((session) => session.status === 'open');
      expect(open.length).toBeLessThanOrEqual(1);
      for (const result of results) {
        if (result.ok) expect(result.url).toBe(open[0]?.url);
        else expect(['session_conflict', 'upstream_error']).toContain(result.code);
      }
    }, 120_000);
  },
);
