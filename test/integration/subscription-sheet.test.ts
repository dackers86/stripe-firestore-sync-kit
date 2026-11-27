import Stripe from 'stripe';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STRIPE_API_VERSION } from '../../src/checkout/stripe-client.js';
import { createMemoryCustomerStore } from '../../src/checkout/memory-store.js';
import { createMemoryTrialStore } from '../../src/checkout/memory-trial-store.js';
import { createSubscriptionSheet } from '../../src/payment-sheet/create-subscription-sheet.js';
import { createSubscriptionSheetStripeClient } from '../../src/payment-sheet/subscription-stripe-client.js';
import { TAG_KEY, createCleanup, integrationKey, runTag, waitFor } from './support.js';
import { belongsTo, claim, ifOwned, madeFor } from './own.js';

const key = integrationKey();

// The subscription payment sheet function against the Stripe TEST API, through the kit's own client wrapper. The test asserts the shape of what is
// returned (as booleans, so that a failing run prints no part of a secret) and what Stripe holds for it. It never grants access: only the subscription
// sync does that. Everything it creates is tagged and removed (deleting a customer cancels its subscriptions).
describe.skipIf(key === undefined)('subscription payment sheet: Stripe test API', () => {
  const cleanup = createCleanup();
  const tag = runTag();
  const AMOUNT = 900;
  let stripe: Stripe;
  let paidPrice: string;
  let trialPrice: string;
  let oneOffPrice: string;
  let sheet: ReturnType<typeof createSubscriptionSheet>;
  const store = createMemoryCustomerStore();

  beforeAll(async () => {
    stripe = new Stripe(key ?? '', { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 3 });
    const product = await stripe.products.create({
      name: `kit integration subscription sheet ${tag}`,
      metadata: { [TAG_KEY]: tag },
    });
    cleanup.add('archive product', () =>
      ifOwned(stripe.products, product.id, (one) => stripe.products.update(one, { active: false })),
    );
    const make = async (extra: Record<string, unknown>): Promise<string> => {
      const price = await stripe.prices.create({
        product: product.id,
        unit_amount: AMOUNT,
        currency: 'gbp',
        metadata: { [TAG_KEY]: tag },
        ...extra,
      });
      cleanup.add('archive price', () =>
        ifOwned(stripe.prices, price.id, (one) => stripe.prices.update(one, { active: false })),
      );
      return price.id;
    };
    paidPrice = await make({ recurring: { interval: 'month' } });
    trialPrice = await make({ recurring: { interval: 'month' } });
    oneOffPrice = await make({});
    sheet = createSubscriptionSheet({
      stripe: createSubscriptionSheetStripeClient(key),
      store,
      prices: {
        [paidPrice]: 'subscription',
        [trialPrice]: 'subscription',
        [oneOffPrice]: 'payment',
      },
      quantities: { [paidPrice]: 2 },
      trialDays: { [trialPrice]: 14 },
      trials: createMemoryTrialStore(),
    });
  });

  afterAll(async () => {
    await cleanup.run();
  });

  /** The function made this customer for the test's own user id: it is tagged on that proof, and its removal registered before anything else. */
  const adopt = async (customerId: string, uid: string): Promise<void> => {
    cleanup.add('delete customer', () =>
      ifOwned(stripe.customers, customerId, (one) => stripe.customers.del(one)),
    );
    await claim(stripe.customers, customerId, madeFor(uid));
  };
  const subscriptionsOf = async (customerId: string, priceId: string) =>
    (await stripe.subscriptions.list({ customer: customerId, price: priceId, status: 'all' })).data;
  const shapes = (result: {
    clientSecret: string;
    ephemeralKeySecret: string;
    customerId: string;
  }) => ({
    customer: /^cus_[A-Za-z0-9]+$/.test(result.customerId),
    ephemeralKey: /^ek_test_[A-Za-z0-9_-]+$/.test(result.ephemeralKeySecret),
    paymentSecret: /^pi_[A-Za-z0-9]+_secret_[A-Za-z0-9]+$/.test(result.clientSecret),
    setupSecret: /^seti_[A-Za-z0-9]+_secret_[A-Za-z0-9]+$/.test(result.clientSecret),
  });

  it('creates an incomplete subscription for the user’s own customer and returns the first payment secret, the key secret and the customer id', async () => {
    const uid = `user_paid_${tag}`;
    const result = await sheet({ uid, priceId: paidPrice });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    await adopt(result.customerId, uid);
    expect(Object.keys(result).sort()).toEqual([
      'clientSecret',
      'customerId',
      'ephemeralKeySecret',
      'intentType',
      'ok',
    ]);
    expect(result.intentType).toBe('payment');
    expect(shapes(result)).toEqual({
      customer: true,
      ephemeralKey: true,
      paymentSecret: true,
      setupSecret: false,
    });
    expect(await store.get(uid)).toBe(result.customerId);

    const [subscription, ...others] = await subscriptionsOf(result.customerId, paidPrice);
    expect(others).toEqual([]);
    expect(subscription?.status).toBe('incomplete'); // not active: the function grants nothing, the sync does when it becomes active
    expect(subscription?.livemode).toBe(false);
    expect(subscription?.metadata['firebaseUid']).toBe(uid);
    expect(subscription?.items.data[0]?.quantity).toBe(2); // from the config, not the request
    expect(subscription?.items.data[0]?.price.id).toBe(paidPrice);
    expect(subscription?.trial_end).toBeNull();

    // What Stripe holds for the first payment: the amount is the price times the server quantity, for this customer, and nothing was paid.
    const intentId = result.clientSecret.split('_secret_')[0] ?? '';
    const intent = await stripe.paymentIntents.retrieve(intentId);
    expect(intent.amount).toBe(AMOUNT * 2);
    expect(intent.currency).toBe('gbp');
    expect(intent.customer).toBe(result.customerId);
    expect(intent.status).toBe('requires_payment_method');
    expect(intent.livemode).toBe(false);
  });

  it('answers the same user and price again with the same subscription, not a second one, then refuses once the user has it', async () => {
    const uid = `user_again_${tag}`;
    const first = await sheet({ uid, priceId: paidPrice });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    await adopt(first.customerId, uid);
    const second = await sheet({ uid, priceId: paidPrice });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.customerId).toBe(first.customerId);
    expect(second.intentType).toBe('payment');
    expect(shapes(second).paymentSecret).toBe(true);
    expect(second.clientSecret.split('_secret_')[0]).toBe(first.clientSecret.split('_secret_')[0]); // the same first payment
    expect(await subscriptionsOf(first.customerId, paidPrice)).toHaveLength(1);

    // The user pays with a Stripe test card: the subscription becomes active, and a third call is refused. The function itself never activated it.
    await stripe.paymentIntents.confirm(
      await claim(
        stripe.paymentIntents,
        first.clientSecret.split('_secret_')[0] ?? '',
        belongsTo(first.customerId),
      ),
      {
        payment_method: 'pm_card_visa',
        return_url: 'https://app.example.test/return',
      },
    );
    await waitFor(async () => {
      const [subscription] = await subscriptionsOf(first.customerId, paidPrice);
      return subscription?.status === 'active' ? true : undefined;
    }, 'the subscription to become active');
    expect(await sheet({ uid, priceId: paidPrice })).toEqual({
      ok: false,
      code: 'already_subscribed',
    });
    expect(await subscriptionsOf(first.customerId, paidPrice)).toHaveLength(1);
  });

  it('gives a trial once: a trialing subscription with a setup intent, reused until the card is set, then refused; a later subscription has no trial', async () => {
    const uid = `user_trial_${tag}`;
    const first = await sheet({ uid, priceId: trialPrice });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    await adopt(first.customerId, uid);
    expect(first.intentType).toBe('setup');
    expect(shapes(first)).toMatchObject({
      customer: true,
      ephemeralKey: true,
      setupSecret: true,
      paymentSecret: false,
    });
    const [subscription] = await subscriptionsOf(first.customerId, trialPrice);
    expect(subscription?.status).toBe('trialing');
    const days = ((subscription?.trial_end ?? 0) - (subscription?.trial_start ?? 0)) / 86_400;
    expect(Math.round(days)).toBe(14);

    const again = await sheet({ uid, priceId: trialPrice }); // no card yet: the same subscription and setup intent come back
    expect(again.ok && again.intentType === 'setup').toBe(true);
    expect(await subscriptionsOf(first.customerId, trialPrice)).toHaveLength(1);

    await stripe.setupIntents.confirm(
      await claim(
        stripe.setupIntents,
        first.clientSecret.split('_secret_')[0] ?? '',
        belongsTo(first.customerId),
      ),
      {
        payment_method: 'pm_card_visa',
        return_url: 'https://app.example.test/return',
      },
    );
    expect(await sheet({ uid, priceId: trialPrice })).toEqual({
      ok: false,
      code: 'already_subscribed',
    });

    // After the subscription ends, the next one has no trial: the user has had it.
    await stripe.subscriptions.cancel(
      await claim(stripe.subscriptions, subscription?.id ?? '', madeFor(uid)),
    );
    const next = await sheet({ uid, priceId: trialPrice });
    expect(next.ok && next.intentType === 'payment').toBe(true);
    const all = await subscriptionsOf(first.customerId, trialPrice);
    expect(all.filter((s) => s.status === 'incomplete')).toHaveLength(1);
    expect(all.filter((s) => s.status === 'incomplete')[0]?.trial_end).toBeNull();
  });

  it('refuses a price that is not on the list and a one-off price, and creates no customer or subscription', async () => {
    const uid = `user_refused_${tag}`;
    const stranger = await stripe.prices.create({
      product: (await stripe.prices.retrieve(paidPrice)).product as string,
      unit_amount: 100,
      currency: 'gbp',
      recurring: { interval: 'month' },
      metadata: { [TAG_KEY]: tag },
    });
    cleanup.add('archive price', () =>
      ifOwned(stripe.prices, stranger.id, (one) => stripe.prices.update(one, { active: false })),
    );
    expect(await sheet({ uid, priceId: stranger.id })).toEqual({
      ok: false,
      code: 'price_not_allowed',
    });
    expect(await sheet({ uid, priceId: oneOffPrice })).toEqual({
      ok: false,
      code: 'price_not_supported',
    });
    expect(await store.get(uid)).toBeUndefined();
  });
});
