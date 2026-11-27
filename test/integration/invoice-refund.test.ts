import Stripe from 'stripe';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STRIPE_API_VERSION } from '../../src/checkout/stripe-client.js';
import { createFirestoreInvoiceStore } from '../../src/invoices/firestore-invoice-store.js';
import { createInvoiceHandlers } from '../../src/invoices/handlers.js';
import { createInvoiceStripeClient } from '../../src/invoices/stripe-client.js';
import { createFlagHandlers } from '../../src/payments/flag-handlers.js';
import { createFlagStripeClient } from '../../src/payments/flag-stripe-client.js';
import { createFirestorePaymentFlagStore } from '../../src/payments/firestore-payment-flags.js';
import { composeHandlers } from '../../src/webhook/compose.js';
import { createWebhookHandler, type LogEntry } from '../../src/webhook/handler.js';
import { createMemoryEventStore } from '../../src/webhook/memory-store.js';
import { emulatorDb, uniqueCollection } from '../emulator/support.js';
import { TAG_KEY, createCleanup, integrationKey, runTag, startFlow, waitFor } from './support.js';
import { ifOwned, owned } from './own.js';

const key = integrationKey();
const EVENTS = ['invoice.paid', 'invoice.finalized', 'charge.refunded', 'charge.refund.updated'];

describe.skipIf(key === undefined)(
  'refunds on a subscription invoice: Stripe test API -> signed webhook -> flags on the invoice document',
  () => {
    const cleanup = createCleanup();
    const tag = runTag();
    const invoices = uniqueCollection('invoices');
    const uid = `user_${tag}`;
    const logs: LogEntry[] = [];
    let stripe: Stripe;
    let stopFlow: () => Promise<void> = () => Promise.resolve();
    let price: string;

    const read = (id: string, ready: (d: Record<string, unknown>) => boolean, what: string) =>
      waitFor(
        async () => {
          const snap = await emulatorDb().collection(invoices).doc(id).get();
          const data = snap.exists ? snap.data() : undefined;
          return data !== undefined && ready(data) ? data : undefined;
        },
        what,
        90_000,
      );

    beforeAll(async () => {
      stripe = new Stripe(key ?? '', { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 3 });
      const db = emulatorDb();
      // A refund event can arrive before the invoice document exists: the flag handler then fails on purpose and Stripe delivers the event again.
      // The CLI forwarder does not retry, so the harness delivers the same request again after a server error, as Stripe would.
      const flow = await startFlow(key ?? '', EVENTS, { redeliver: { times: 6, delayMs: 3_000 } });
      stopFlow = flow.stop;
      flow.useHandler(
        createWebhookHandler({
          endpointSecret: flow.secret,
          store: createMemoryEventStore(),
          handlers: composeHandlers(
            createInvoiceHandlers({
              erased: false,
              stripe: createInvoiceStripeClient(key),
              invoices: createFirestoreInvoiceStore(db, { collection: invoices }),
            }),
            createFlagHandlers({
              erased: false,
              stripe: createFlagStripeClient(key),
              flags: createFirestorePaymentFlagStore(db, { collection: 'unusedPayments' }),
              invoiceFlags: createFirestorePaymentFlagStore(db, { collection: invoices }),
            }),
          ),
          log: (entry) => logs.push(entry),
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
      const created = await stripe.prices.create({
        product: product.id,
        currency: 'gbp',
        unit_amount: 1900,
        recurring: { interval: 'month' },
        metadata: { [TAG_KEY]: tag },
      });
      cleanup.add('archive price', () =>
        ifOwned(stripe.prices, created.id, (one) => stripe.prices.update(one, { active: false })),
      );
      price = created.id;
    }, 120_000);

    afterAll(async () => {
      await stopFlow();
      await cleanup.run();
    }, 120_000);

    it('flags a partial then a full refund of a subscription payment on the invoice document of its user, and follows a refund update', async () => {
      const customer = await stripe.customers.create({
        metadata: { [TAG_KEY]: tag, firebaseUid: uid },
      });
      cleanup.add('delete customer', () =>
        ifOwned(stripe.customers, customer.id, (one) => stripe.customers.del(one)),
      );
      const method = await stripe.paymentMethods.attach('pm_card_visa', {
        customer: await owned(stripe.customers, customer.id),
      });
      await stripe.customers.update(await owned(stripe.customers, customer.id), {
        invoice_settings: { default_payment_method: method.id },
      });
      const sub = await stripe.subscriptions.create({
        customer: customer.id,
        items: [{ price }],
        expand: ['latest_invoice'],
        metadata: { [TAG_KEY]: tag, firebaseUid: uid },
      });
      const invoice = sub.latest_invoice;
      if (invoice === null || typeof invoice === 'string') throw new Error('no first invoice');
      await read(invoice.id, (d) => d['status'] === 'paid', 'the paid invoice document');

      // The payment of a subscription invoice carries no user id, so the user is found through the invoice.
      const paid = await stripe.invoicePayments.list({ invoice: invoice.id, limit: 1 });
      const intent = paid.data[0]?.payment.payment_intent;
      const paymentIntent = typeof intent === 'string' ? intent : intent?.id;
      if (paymentIntent === undefined) throw new Error('the invoice has no payment intent');

      const first = await stripe.refunds.create({
        payment_intent: paymentIntent,
        amount: 500,
        metadata: { [TAG_KEY]: tag },
      });
      expect(
        await read(invoice.id, (d) => d['refunded'] === true, 'the partial refund flag'),
      ).toMatchObject({
        status: 'paid',
        firebaseUid: uid,
        refunded: true,
        amountRefunded: 500,
        fullyRefunded: false,
      });

      await stripe.refunds.create({
        payment_intent: paymentIntent,
        amount: 1400,
        metadata: { [TAG_KEY]: tag },
      });
      expect(
        await read(invoice.id, (d) => d['fullyRefunded'] === true, 'the full refund flag'),
      ).toMatchObject({ refunded: true, amountRefunded: 1900, fullyRefunded: true });

      // Updating a refund sends charge.refund.updated; the flags are read from the charge as it is now, so they stay as they are.
      await stripe.refunds.update(await owned(stripe.refunds, first.id), {
        metadata: { [TAG_KEY]: tag, note: 'updated' },
      });
      await waitFor(
        () =>
          Promise.resolve(
            logs.find((l) => l.type === 'charge.refund.updated' && l.code === 'applied'),
          ),
        'the refund update event to be applied',
        90_000,
      );
      const after = await read(invoice.id, () => true, 'the invoice document');
      expect(after).toMatchObject({ refunded: true, amountRefunded: 1900, fullyRefunded: true });
    }, 240_000);
  },
);
