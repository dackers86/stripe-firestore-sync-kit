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
import { belongsTo, claim, ifOwned, owned } from './own.js';

const key = integrationKey();
const EVENTS = [
  'invoice.paid',
  'invoice.payment_failed',
  'invoice.finalized',
  'invoice.voided',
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
    /** Holds ONE invoice fetch that sees an open invoice, after it has read it and before the handler writes: an older observation that is applied late. */
    const gate = {
      armed: false,
      active: 0,
      held: Promise.resolve(),
      release: (): void => undefined,
      arm() {
        this.armed = true;
        this.held = new Promise((resolve) => {
          this.signal = resolve;
        });
        this.released = new Promise((resolve) => {
          this.release = () => {
            resolve();
          };
        });
      },
      signal: (): void => undefined,
      released: Promise.resolve(),
    };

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
      cleanup.add('delete test clock', () =>
        ifOwned(stripe.testHelpers.testClocks, clock.id, (one) =>
          stripe.testHelpers.testClocks.del(one),
        ),
      );
      const customer = await stripe.customers.create({
        test_clock: clock.id,
        metadata: { [TAG_KEY]: tag, firebaseUid: `user_${tag}` },
      });
      const method = await stripe.paymentMethods.attach(card, {
        customer: await owned(stripe.customers, customer.id),
      });
      await stripe.customers.update(await owned(stripe.customers, customer.id), {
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
        metadata: { [TAG_KEY]: tag, firebaseUid: `user_${tag}` },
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
      const realInvoices = createInvoiceStripeClient(key);
      const gatedInvoices = {
        invoices: {
          ...realInvoices.invoices,
          retrieve: async (id: string) => {
            const invoice = await realInvoices.invoices.retrieve(id);
            if (gate.armed && invoice.status === 'open') {
              gate.armed = false;
              gate.signal();
              await gate.released;
            }
            return invoice;
          },
        },
      };
      const registry = composeHandlers(
        createInvoiceHandlers({
          erased: false,
          stripe: gatedInvoices,
          invoices: createFirestoreInvoiceStore(db, { collection: invoices }),
        }),
        createSubscriptionHandlers({
          erased: false,
          source: createStripeSubscriptionSource(key),
          store: createFirestoreSubscriptionStore(db, { collection: subscriptions }),
        }),
      );
      // every handler run is counted while it is under way, so a test can wait for the events it triggered to be fully processed
      const counted = Object.fromEntries(
        Object.entries(registry).map(([type, handler]) => [
          type,
          async (event: Parameters<typeof handler>[0]) => {
            gate.active += 1;
            try {
              return await handler(event);
            } finally {
              gate.active -= 1;
            }
          },
        ]),
      );
      flow.useHandler(
        createWebhookHandler({
          endpointSecret: flow.secret,
          store: createMemoryEventStore(),
          handlers: counted,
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
        unit_amount: 1000,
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

    it('a working card pays the invoice after a failed first payment: the invoice is paid and the subscription is active', async () => {
      const customer = await newCustomer('pm_card_chargeCustomerFail');
      const { sub, invoice } = await subscribe(customer);
      await read(invoices, invoice.id, (d) => d['status'] === 'open', 'the open invoice');
      const good = await stripe.paymentMethods.attach('pm_card_visa', {
        customer: await owned(stripe.customers, customer),
      });
      await stripe.invoices.pay(await claim(stripe.invoices, invoice.id, belongsTo(customer)), {
        payment_method: good.id,
      });
      expect(
        await read(invoices, invoice.id, (d) => d['status'] === 'paid', 'the paid invoice'),
      ).toMatchObject({ status: 'paid', amountPaid: 1000, subscriptionId: sub.id });
      expect(
        await read(
          subscriptions,
          sub.id,
          (d) => d['status'] === 'active',
          'the active subscription',
        ),
      ).toMatchObject({ status: 'active', uid: `user_${tag}` });
    }, 180_000);

    it('writes a void invoice after an open invoice is voided', async () => {
      const { sub, invoice } = await subscribe(await newCustomer('pm_card_chargeCustomerFail'));
      await read(invoices, invoice.id, (d) => d['status'] === 'open', 'the open invoice');
      const billed = typeof invoice.customer === 'string' ? invoice.customer : '';
      await stripe.invoices.voidInvoice(
        await claim(stripe.invoices, invoice.id, belongsTo(await owned(stripe.customers, billed))),
      );
      expect(
        await read(invoices, invoice.id, (d) => d['status'] === 'void', 'the void invoice'),
      ).toMatchObject({ status: 'void', amountPaid: 0, subscriptionId: sub.id });
    }, 180_000);

    it('an event whose fetch saw the invoice open, but whose write comes after the invoice was paid, does not move the paid invoice back', async () => {
      // Order, on purpose: (1) the handler of an early event reads the invoice while it is OPEN and is held before it writes; (2) the invoice is paid and its
      // paid document is stored; (3) the held handler is released and finishes. Its older observation must be refused, so the document stays paid.
      const customer = await newCustomer('pm_card_chargeCustomerFail');
      gate.arm();
      const { sub, invoice } = await subscribe(customer);
      await gate.held;
      const good = await stripe.paymentMethods.attach('pm_card_visa', {
        customer: await owned(stripe.customers, customer),
      });
      await stripe.invoices.pay(await claim(stripe.invoices, invoice.id, belongsTo(customer)), {
        payment_method: good.id,
      });
      await read(invoices, invoice.id, (d) => d['status'] === 'paid', 'the paid invoice');
      gate.release();
      await waitFor(
        () => Promise.resolve(gate.active === 0 ? true : undefined),
        'every handler to finish',
        60_000,
      );
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      await waitFor(
        () => Promise.resolve(gate.active === 0 ? true : undefined),
        'every handler to finish again',
        60_000,
      );
      const doc = (await emulatorDb().collection(invoices).doc(invoice.id).get()).data();
      expect(doc, 'the late write of an older observation was refused').toMatchObject({
        status: 'paid',
        amountPaid: 1000,
        subscriptionId: sub.id,
      });
    }, 180_000);
  },
);
