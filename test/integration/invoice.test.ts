import Stripe from 'stripe';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STRIPE_API_VERSION } from '../../src/checkout/stripe-client.js';
import { createFirestoreInvoiceStore } from '../../src/invoices/firestore-invoice-store.js';
import { createInvoiceHandlers } from '../../src/invoices/handlers.js';
import { createInvoiceStripeClient } from '../../src/invoices/stripe-client.js';
import { createFirestoreSubscriptionStore } from '../../src/subscriptions/firestore-store.js';
import { createStripeSubscriptionSource } from '../../src/subscriptions/stripe-source.js';
import { createSubscriptionHandlers } from '../../src/subscriptions/sync.js';
import { composeHandlers } from '../../src/webhook/compose.js';
import { createWebhookHandler } from '../../src/webhook/handler.js';
import { createMemoryEventStore } from '../../src/webhook/memory-store.js';
import { emulatorDb, uniqueCollection } from '../emulator/support.js';
import { TAG_KEY, createCleanup, integrationKey, runTag, startFlow, waitFor } from './support.js';

const key = integrationKey();
const EVENTS = [
  'invoice.paid',
  'invoice.payment_failed',
  'invoice.finalized',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
];

describe.skipIf(key === undefined)(
  'invoices: Stripe test API -> signed webhook -> Firestore invoice and subscription documents',
  () => {
    const cleanup = createCleanup();
    const tag = runTag();
    const invoices = uniqueCollection('invoices');
    const subscriptions = uniqueCollection('subscriptions');
    let stripe: Stripe;
    let stopFlow: () => Promise<void> = () => Promise.resolve();
    let price: string;

    const read = (
      collection: string,
      id: string,
      ready: (d: Record<string, unknown>) => boolean,
      what: string,
    ) =>
      waitFor(
        async () => {
          const snap = await emulatorDb().collection(collection).doc(id).get();
          const data = snap.exists ? snap.data() : undefined;
          return data !== undefined && ready(data) ? data : undefined;
        },
        what,
        60_000,
      );

    /** A customer with a test card of the given kind; its customer is removed when the test clock is. */
    async function newCustomer(card: string) {
      const clock = await stripe.testHelpers.testClocks.create({
        frozen_time: Math.floor(Date.now() / 1000),
        name: tag,
      });
      cleanup.add('delete test clock', () => stripe.testHelpers.testClocks.del(clock.id));
      const customer = await stripe.customers.create({
        test_clock: clock.id,
        metadata: { [TAG_KEY]: tag, firebaseUid: `user_${tag}` },
      });
      const method = await stripe.paymentMethods.attach(card, { customer: customer.id });
      await stripe.customers.update(customer.id, {
        invoice_settings: { default_payment_method: method.id },
      });
      return customer.id;
    }

    /** The first invoice of a subscription; an invoice that cannot be paid leaves the subscription incomplete. */
    async function subscribe(customer: string) {
      const sub = await stripe.subscriptions.create({
        customer,
        items: [{ price }],
        payment_behavior: 'allow_incomplete',
        expand: ['latest_invoice'],
        metadata: { firebaseUid: `user_${tag}` },
      });
      const invoice = sub.latest_invoice;
      if (invoice === null || typeof invoice === 'string') throw new Error('no first invoice');
      return { sub, invoice };
    }

    beforeAll(async () => {
      stripe = new Stripe(key ?? '', { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 3 });
      const db = emulatorDb();
      const flow = await startFlow(key ?? '', EVENTS);
      stopFlow = flow.stop;
      flow.useHandler(
        createWebhookHandler({
          endpointSecret: flow.secret,
          store: createMemoryEventStore(),
          handlers: composeHandlers(
            createInvoiceHandlers({
              stripe: createInvoiceStripeClient(key),
              invoices: createFirestoreInvoiceStore(db, { collection: invoices }),
            }),
            createSubscriptionHandlers({
              source: createStripeSubscriptionSource(key),
              store: createFirestoreSubscriptionStore(db, { collection: subscriptions }),
            }),
          ),
        }),
      );
      const product = await stripe.products.create({
        name: `Kit test ${tag}`,
        metadata: { [TAG_KEY]: tag },
      });
      cleanup.add('archive product', () => stripe.products.update(product.id, { active: false }));
      const created = await stripe.prices.create({
        product: product.id,
        currency: 'gbp',
        unit_amount: 1000,
        recurring: { interval: 'month' },
        metadata: { [TAG_KEY]: tag },
      });
      cleanup.add('archive price', () => stripe.prices.update(created.id, { active: false }));
      price = created.id;
    }, 120_000);

    afterAll(async () => {
      await stopFlow();
      await cleanup.run();
    }, 120_000);

    it('writes a paid invoice with the amounts, the user and the subscription when the first payment succeeds', async () => {
      const { sub, invoice } = await subscribe(await newCustomer('pm_card_visa'));
      const doc = await read(
        invoices,
        invoice.id,
        (d) => d['status'] === 'paid',
        'the paid invoice',
      );
      expect(doc).toMatchObject({
        status: 'paid',
        amountDue: 1000,
        amountPaid: 1000,
        currency: 'gbp',
        firebaseUid: `user_${tag}`,
        subscriptionId: sub.id,
      });
      expect(
        await read(
          subscriptions,
          sub.id,
          (d) => d['status'] === 'active',
          'the active subscription',
        ),
      ).toMatchObject({
        status: 'active',
      });
    }, 120_000);

    it('writes an open invoice with nothing paid, and an incomplete subscription, when the first payment fails', async () => {
      const { sub, invoice } = await subscribe(await newCustomer('pm_card_chargeCustomerFail'));
      const doc = await read(
        invoices,
        invoice.id,
        (d) => d['status'] === 'open',
        'the open invoice',
      );
      expect(doc).toMatchObject({
        status: 'open',
        amountDue: 1000,
        amountPaid: 0,
        subscriptionId: sub.id,
      });
      expect(
        await read(
          subscriptions,
          sub.id,
          (d) => d['status'] === 'incomplete',
          'the incomplete subscription',
        ),
      ).toMatchObject({ status: 'incomplete' });
    }, 120_000);

    it('after a failed first payment, a working card pays the same invoice: the invoice is paid and the subscription becomes active', async () => {
      const customer = await newCustomer('pm_card_chargeCustomerFail');
      const { sub, invoice } = await subscribe(customer);
      await read(invoices, invoice.id, (d) => d['status'] === 'open', 'the open invoice');
      const good = await stripe.paymentMethods.attach('pm_card_visa', { customer });
      await stripe.invoices.pay(invoice.id, { payment_method: good.id });
      expect(
        await read(invoices, invoice.id, (d) => d['status'] === 'paid', 'the paid invoice'),
      ).toMatchObject({
        status: 'paid',
        amountPaid: 1000,
        subscriptionId: sub.id,
      });
      expect(
        await read(
          subscriptions,
          sub.id,
          (d) => d['status'] === 'active',
          'the active subscription',
        ),
      ).toMatchObject({ status: 'active', uid: `user_${tag}` });
      const stale = await emulatorDb().collection(invoices).doc(invoice.id).get();
      expect(stale.data()?.['status'], 'a late failure event cannot move a paid invoice back').toBe(
        'paid',
      );
    }, 180_000);
  },
);
