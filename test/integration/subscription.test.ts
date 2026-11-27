import Stripe from 'stripe';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STRIPE_API_VERSION } from '../../src/checkout/stripe-client.js';
import { createFirestoreSubscriptionStore } from '../../src/subscriptions/firestore-store.js';
import { createStripeSubscriptionSource } from '../../src/subscriptions/stripe-source.js';
import { createSubscriptionHandlers } from '../../src/subscriptions/sync.js';
import { createWebhookHandler } from '../../src/webhook/handler.js';
import { createMemoryEventStore } from '../../src/webhook/memory-store.js';
import { emulatorDb, uniqueCollection } from '../emulator/support.js';
import { TAG_KEY, createCleanup, integrationKey, runTag, startFlow, waitFor } from './support.js';
import { belongsTo, claim, ifOwned, owned } from './own.js';

const key = integrationKey();
const EVENTS = [
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'customer.subscription.paused',
  'customer.subscription.resumed',
  'customer.subscription.trial_will_end',
  'invoice.paid',
  'invoice.payment_failed',
];
const DAY = 86_400;

describe.skipIf(key === undefined)(
  'subscriptions on test clocks: Stripe test API -> signed webhook -> Firestore',
  () => {
    const cleanup = createCleanup();
    const tag = runTag();
    const collection = uniqueCollection('subscriptions');
    let stripe: Stripe;
    let stopFlow: () => Promise<void> = () => Promise.resolve();
    let basic: string;
    let premium: string;

    const doc = (id: string, ready: (data: Record<string, unknown>) => boolean, what: string) =>
      waitFor(
        async () => {
          const snap = await emulatorDb().collection(collection).doc(id).get();
          const data = snap.exists ? snap.data() : undefined;
          return data !== undefined && ready(data) ? data : undefined;
        },
        what,
        60_000,
      );

    /** A customer on its own test clock (deleting the clock deletes the customer and its subscriptions), with or without a card. */
    async function newCustomer(withCard: boolean) {
      const clock = await stripe.testHelpers.testClocks.create({
        frozen_time: Math.floor(Date.now() / 1000),
        name: tag,
      });
      cleanup.add('delete test clock', () =>
        ifOwned(stripe.testHelpers.testClocks, clock.id, (one) =>
          stripe.testHelpers.testClocks.del(one),
        ),
      );
      const customer = await stripe.customers.create({
        test_clock: clock.id,
        metadata: { [TAG_KEY]: tag, firebaseUid: `user_${tag}` },
      });
      if (withCard) {
        await addCard(customer.id);
      }
      return { clock: clock.id, customer: customer.id, from: clock.frozen_time };
    }

    /** Attaches Stripe's test Visa to the customer and makes it the default payment method. */
    async function addCard(customer: string) {
      const method = await stripe.paymentMethods.attach('pm_card_visa', {
        customer: await owned(stripe.customers, customer),
      });
      await stripe.customers.update(await owned(stripe.customers, customer), {
        invoice_settings: { default_payment_method: method.id },
      });
    }

    async function advance(clockId: string, toS: number) {
      await stripe.testHelpers.testClocks.advance(
        await owned(stripe.testHelpers.testClocks, clockId),
        { frozen_time: toS },
      );
      await waitFor(
        async () => {
          const c = await stripe.testHelpers.testClocks.retrieve(clockId);
          return c.status === 'ready' ? c : undefined;
        },
        'the test clock to finish advancing',
        120_000,
      );
    }

    beforeAll(async () => {
      stripe = new Stripe(key ?? '', { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 3 });
      const flow = await startFlow(key ?? '', EVENTS);
      stopFlow = flow.stop;
      flow.useHandler(
        createWebhookHandler({
          endpointSecret: flow.secret,
          store: createMemoryEventStore(),
          handlers: createSubscriptionHandlers({
            erased: false,
            source: createStripeSubscriptionSource(key),
            store: createFirestoreSubscriptionStore(emulatorDb(), { collection }),
          }),
        }),
      );
      const product = await stripe.products.create({
        name: `Kit test ${tag}`,
        metadata: { [TAG_KEY]: tag },
      });
      cleanup.add('archive product', () =>
        ifOwned(stripe.products, product.id, (one) =>
          stripe.products.update(one, { active: false }),
        ),
      );
      const price = (amount: number) =>
        stripe.prices
          .create({
            product: product.id,
            currency: 'gbp',
            unit_amount: amount,
            recurring: { interval: 'month' },
            metadata: { [TAG_KEY]: tag },
          })
          .then((created) => {
            cleanup.add('archive price', () =>
              ifOwned(stripe.prices, created.id, (one) =>
                stripe.prices.update(one, { active: false }),
              ),
            );
            return created.id;
          });
      basic = await price(1000);
      premium = await price(2000);
    }, 120_000);

    afterAll(async () => {
      await stopFlow();
      await cleanup.run();
    }, 120_000);

    it('writes an active subscription with the user, the price and the period end', async () => {
      const c = await newCustomer(true);
      const sub = await stripe.subscriptions.create({
        customer: c.customer,
        items: [{ price: basic }],
        metadata: { [TAG_KEY]: tag, firebaseUid: `user_${tag}` },
      });
      const data = await doc(sub.id, (d) => d['status'] === 'active', 'the active subscription');
      expect(data).toMatchObject({
        uid: `user_${tag}`,
        status: 'active',
        priceIds: [basic],
        cancelAtPeriodEnd: false,
      });
    }, 120_000);

    it('goes from trialing to active when the trial ends and the first invoice is paid', async () => {
      const c = await newCustomer(true);
      const sub = await stripe.subscriptions.create({
        customer: c.customer,
        items: [{ price: basic }],
        trial_period_days: 3,
        metadata: { [TAG_KEY]: tag, firebaseUid: `user_${tag}` },
      });
      expect(await doc(sub.id, (d) => d['status'] === 'trialing', 'the trial')).toMatchObject({
        status: 'trialing',
      });
      await advance(c.clock, c.from + 4 * DAY);
      expect(
        await doc(sub.id, (d) => d['status'] === 'active', 'the active subscription'),
      ).toMatchObject({ status: 'active' });
    }, 240_000);

    it('moves the period end forward when the subscription renews', async () => {
      const c = await newCustomer(true);
      const sub = await stripe.subscriptions.create({
        customer: c.customer,
        items: [{ price: basic }],
        metadata: { [TAG_KEY]: tag, firebaseUid: `user_${tag}` },
      });
      const first = await doc(sub.id, (d) => d['status'] === 'active', 'the active subscription');
      await advance(c.clock, c.from + 33 * DAY);
      const renewed = await doc(
        sub.id,
        (d) => toMs(d['currentPeriodEnd']) > toMs(first['currentPeriodEnd']),
        'the renewed period',
      );
      expect(toMs(renewed['currentPeriodEnd'])).toBeGreaterThan(toMs(first['currentPeriodEnd']));
      expect(renewed['status']).toBe('active');
    }, 240_000);

    it('flags cancel at period end, then stores the cancellation when the period ends', async () => {
      const c = await newCustomer(true);
      const sub = await stripe.subscriptions.create({
        customer: c.customer,
        items: [{ price: basic }],
        metadata: { [TAG_KEY]: tag, firebaseUid: `user_${tag}` },
      });
      await doc(sub.id, (d) => d['status'] === 'active', 'the active subscription');
      await stripe.subscriptions.update(await owned(stripe.subscriptions, sub.id), {
        cancel_at_period_end: true,
      });
      expect(
        await doc(sub.id, (d) => d['cancelAtPeriodEnd'] === true, 'the cancel flag'),
      ).toMatchObject({
        status: 'active',
        cancelAtPeriodEnd: true,
      });
      await advance(c.clock, c.from + 33 * DAY);
      expect(
        await doc(sub.id, (d) => d['status'] === 'canceled', 'the cancellation'),
      ).toMatchObject({
        status: 'canceled',
      });
    }, 240_000);

    it('stores the new price after an upgrade and again after a downgrade', async () => {
      const c = await newCustomer(true);
      const sub = await stripe.subscriptions.create({
        customer: c.customer,
        items: [{ price: basic }],
        metadata: { [TAG_KEY]: tag, firebaseUid: `user_${tag}` },
      });
      await doc(sub.id, (d) => d['status'] === 'active', 'the active subscription');
      const item = sub.items.data[0]?.id ?? '';
      await stripe.subscriptions.update(await owned(stripe.subscriptions, sub.id), {
        items: [{ id: item, price: premium }],
      });
      expect(
        await doc(
          sub.id,
          (d) => JSON.stringify(d['priceIds']) === JSON.stringify([premium]),
          'the upgrade',
        ),
      ).toMatchObject({ priceIds: [premium] });
      await stripe.subscriptions.update(await owned(stripe.subscriptions, sub.id), {
        items: [{ id: item, price: basic }],
      });
      expect(
        await doc(
          sub.id,
          (d) => JSON.stringify(d['priceIds']) === JSON.stringify([basic]),
          'the downgrade',
        ),
      ).toMatchObject({ priceIds: [basic] });
    }, 180_000);

    it('stores a paused subscription when a trial ends without a card, then an active one after it is resumed', async () => {
      const c = await newCustomer(false);
      const sub = await stripe.subscriptions.create({
        customer: c.customer,
        items: [{ price: basic }],
        trial_period_days: 2,
        trial_settings: { end_behavior: { missing_payment_method: 'pause' } },
        metadata: { [TAG_KEY]: tag, firebaseUid: `user_${tag}` },
      });
      await doc(sub.id, (d) => d['status'] === 'trialing', 'the trial');
      await advance(c.clock, c.from + 3 * DAY);
      expect(
        await doc(sub.id, (d) => d['status'] === 'paused', 'the paused subscription'),
      ).toMatchObject({
        status: 'paused',
      });
      await addCard(c.customer);
      // Resuming creates an invoice for the new period; paying it with the new card makes the subscription active again.
      const resumed = await stripe.subscriptions.resume(await owned(stripe.subscriptions, sub.id), {
        expand: ['latest_invoice'],
      });
      const invoice = resumed.latest_invoice;
      if (invoice === null || typeof invoice === 'string') throw new Error('no resumption invoice');
      if (invoice.status === 'open')
        await stripe.invoices.pay(
          await claim(
            stripe.invoices,
            invoice.id,
            belongsTo(await owned(stripe.customers, c.customer)),
          ),
        );
      expect(
        await doc(sub.id, (d) => d['status'] === 'active', 'the resumed subscription'),
      ).toMatchObject({
        status: 'active',
      });
    }, 240_000);
  },
);

/** A stored time as milliseconds (the emulator returns a Firestore timestamp). */
function toMs(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  const toMillis = (value as { toMillis?: () => number } | null)?.toMillis;
  return typeof toMillis === 'function' ? toMillis.call(value) : 0;
}
