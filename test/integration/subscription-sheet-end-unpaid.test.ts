import Stripe from 'stripe';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STRIPE_API_VERSION } from '../../src/checkout/stripe-client.js';
import { createSubscriptionSheet } from '../../src/payment-sheet/create-subscription-sheet.js';
import { createSubscriptionSheetStripeClient } from '../../src/payment-sheet/subscription-stripe-client.js';
import { TAG_KEY, createCleanup, integrationKey, runTag, waitFor } from './support.js';
import { belongsTo, claim, ifOwned, madeFor, runCustomerStore } from './own.js';

const key = integrationKey();

// The subscription payment sheet with `endUnpaidForAnotherPrice` against the Stripe TEST API, the whole call through the kit's own client wrapper:
// an unpaid subscription to another price of the group is ended, while a paid one and one whose payment has started are left. Everything it
// creates is tagged and removed (deleting a customer cancels its subscriptions).
describe.skipIf(key === undefined)(
  'subscription sheet, end an unpaid subscription: Stripe test API',
  () => {
    const cleanup = createCleanup();
    const tag = runTag();
    let stripe: Stripe;
    let priceA: string;
    let priceB: string;
    let sheet: ReturnType<typeof createSubscriptionSheet>;
    const store = runCustomerStore(() => stripe);

    beforeAll(async () => {
      stripe = new Stripe(key ?? '', { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 3 });
      const product = await stripe.products.create({
        name: `kit integration end unpaid ${tag}`,
        metadata: { [TAG_KEY]: tag },
      });
      cleanup.add('archive product', () =>
        ifOwned(stripe.products, product.id, (one) =>
          stripe.products.update(one, { active: false }),
        ),
      );
      const make = async (amount: number): Promise<string> => {
        const price = await stripe.prices.create({
          product: product.id,
          unit_amount: amount,
          currency: 'gbp',
          recurring: { interval: 'month' },
          metadata: { [TAG_KEY]: tag },
        });
        cleanup.add('archive price', () =>
          ifOwned(stripe.prices, price.id, (one) => stripe.prices.update(one, { active: false })),
        );
        return price.id;
      };
      priceA = await make(900);
      priceB = await make(1500);
      sheet = createSubscriptionSheet({
        stripe: createSubscriptionSheetStripeClient(key),
        store,
        prices: { [priceA]: 'subscription', [priceB]: 'subscription' },
        priceGroups: { plans: [priceA, priceB] },
        endUnpaidForAnotherPrice: true,
      });
    });

    afterAll(async () => {
      await cleanup.run();
    });

    const adopt = async (customerId: string, uid: string): Promise<void> => {
      cleanup.add('delete customer', () =>
        ifOwned(stripe.customers, customerId, (one) => stripe.customers.del(one)),
      );
      await claim(stripe.customers, customerId, madeFor(uid));
    };
    const subscriptionsOf = async (customerId: string, priceId: string) =>
      (await stripe.subscriptions.list({ customer: customerId, price: priceId, status: 'all' }))
        .data;
    const intentOf = (clientSecret: string): string => clientSecret.split('_secret_')[0] ?? '';
    const firstSheet = async (uid: string, priceId: string) => {
      const result = await sheet({ uid, priceId });
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('the sheet was refused');
      await adopt(result.customerId, uid);
      return result;
    };

    it('ends an unpaid subscription to the other price and hands out the sheet of the new one', async () => {
      const uid = `user_end_${tag}`;
      const first = await firstSheet(uid, priceA);
      const [old] = await subscriptionsOf(first.customerId, priceA);
      expect(old?.status).toBe('incomplete');
      const invoice = (
        await stripe.subscriptions.retrieve(old?.id ?? '', { expand: ['latest_invoice'] })
      ).latest_invoice as Stripe.Invoice;

      const second = await sheet({ uid, priceId: priceB });
      expect(second.ok).toBe(true);
      if (!second.ok) return;
      expect(second.customerId).toBe(first.customerId);
      expect(intentOf(second.clientSecret)).not.toBe(intentOf(first.clientSecret));

      expect((await stripe.subscriptions.retrieve(old?.id ?? '')).status).toBe(
        'incomplete_expired',
      );
      expect((await stripe.invoices.retrieve(invoice.id)).status).toBe('void');
      const [fresh, ...others] = await subscriptionsOf(first.customerId, priceB);
      expect(others).toEqual([]);
      expect(fresh?.status).toBe('incomplete');
      expect(fresh?.metadata['firebaseUid']).toBe(uid);
      // The sheet that was handed out for the ended subscription can no longer be paid.
      await expect(
        stripe.paymentIntents.confirm(
          await claim(
            stripe.paymentIntents,
            intentOf(first.clientSecret),
            belongsTo(first.customerId),
          ),
          { payment_method: 'pm_card_visa', return_url: 'https://app.example.test/return' },
        ),
      ).rejects.toThrow();
    });

    it('never ends a paid subscription: the call answers already_subscribed', async () => {
      const uid = `user_paid_${tag}`;
      const first = await firstSheet(uid, priceA);
      await stripe.paymentIntents.confirm(
        await claim(
          stripe.paymentIntents,
          intentOf(first.clientSecret),
          belongsTo(first.customerId),
        ),
        { payment_method: 'pm_card_visa', return_url: 'https://app.example.test/return' },
      );
      await waitFor(async () => {
        const [one] = await subscriptionsOf(first.customerId, priceA);
        return one?.status === 'active' ? true : undefined;
      }, 'the subscription to become active');

      expect(await sheet({ uid, priceId: priceB })).toEqual({
        ok: false,
        code: 'already_subscribed',
      });
      expect((await subscriptionsOf(first.customerId, priceA))[0]?.status).toBe('active');
      expect(await subscriptionsOf(first.customerId, priceB)).toEqual([]);
    });

    it('leaves a subscription whose payment has started: the call answers payment_pending', async () => {
      const uid = `user_started_${tag}`;
      const first = await firstSheet(uid, priceA);
      const intent = await stripe.paymentIntents.confirm(
        await claim(
          stripe.paymentIntents,
          intentOf(first.clientSecret),
          belongsTo(first.customerId),
        ),
        {
          payment_method: 'pm_card_threeDSecure2Required',
          return_url: 'https://app.example.test/return',
        },
      );
      expect(intent.status).toBe('requires_action');

      expect(await sheet({ uid, priceId: priceB })).toEqual({ ok: false, code: 'payment_pending' });
      expect((await subscriptionsOf(first.customerId, priceA))[0]?.status).toBe('incomplete');
      expect(await subscriptionsOf(first.customerId, priceB)).toEqual([]);
    });

    it('leaves the unpaid subscription of another user', async () => {
      const other = `user_other_${tag}`;
      const mine = `user_mine_${tag}`;
      const theirs = await firstSheet(other, priceA);
      const result = await firstSheet(mine, priceB);
      expect(result.customerId).not.toBe(theirs.customerId);
      expect((await subscriptionsOf(theirs.customerId, priceA))[0]?.status).toBe('incomplete');
    });
  },
);
