import { describe, expect, it } from 'vitest';
import { createInvoiceHandlers } from '../src/invoices/handlers.js';
import { createFirestoreInvoiceStore } from '../src/invoices/firestore-invoice-store.js';
import type { InvoiceObject, InvoiceStripeClient } from '../src/invoices/types.js';
import { createMemorySubscriptionStore } from '../src/subscriptions/memory-store.js';
import { createSubscriptionHandlers } from '../src/subscriptions/sync.js';
import type { SubscriptionSnapshot, SubscriptionSource } from '../src/subscriptions/types.js';
import { composeHandlers } from '../src/webhook/compose.js';
import { createWebhookHandler, type LogEntry } from '../src/webhook/handler.js';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';
import { FAKE_SECRET, eventBody, header } from './support/sign.js';

const NOW_MS = Date.parse('2026-11-19T12:00:00Z');
const NOW_S = Math.floor(NOW_MS / 1000);
const TYPES = ['invoice.paid', 'invoice.payment_failed'] as const;

const invoice = (over: Partial<InvoiceObject> = {}): InvoiceObject => ({
  id: 'in_test_0001',
  status: 'paid',
  amount_due: 1900,
  amount_paid: 1900,
  currency: 'gbp',
  livemode: false,
  created: 1_798_765_000,
  customer: 'cus_test_1',
  subscription: 'sub_test_0001',
  subscription_metadata: { firebaseUid: 'user_1' },
  ...over,
});
const snapshot = (over: Partial<SubscriptionSnapshot> = {}): SubscriptionSnapshot => ({
  id: 'sub_test_0001',
  customerId: 'cus_test_1',
  uid: 'user_1',
  status: 'active',
  priceIds: ['price_test_1'],
  currentPeriodEnd: 1_800_000_000,
  cancelAtPeriodEnd: false,
  livemode: false,
  ...over,
});

interface Behaviour {
  invoice?: () => Promise<InvoiceObject>;
  subscription?: () => Promise<SubscriptionSnapshot | null>;
}

/** Both registries behind one webhook handler, exactly as a caller wires them, with fakes for Stripe and the databases. */
function setup(behaviour: Behaviour = {}) {
  const calls: string[] = [];
  const state: Behaviour = { ...behaviour };
  const invoiceStripe: InvoiceStripeClient = {
    invoices: {
      retrieve: () => {
        calls.push('invoice');
        return (state.invoice ?? (() => Promise.resolve(invoice())))();
      },
    },
  };
  const source: SubscriptionSource = {
    retrieve: () => {
      calls.push('subscription');
      return (state.subscription ?? (() => Promise.resolve(snapshot())))();
    },
  };
  const db = createFakePaymentDb();
  const subscriptions = createMemorySubscriptionStore();
  const events = createMemoryEventStore();
  const logs: LogEntry[] = [];
  const handle = createWebhookHandler({
    endpointSecret: FAKE_SECRET,
    store: events,
    now: () => NOW_MS,
    log: (entry) => logs.push(entry),
    handlers: composeHandlers(
      createInvoiceHandlers({
        erased: false,
        stripe: invoiceStripe,
        invoices: createFirestoreInvoiceStore(db),
        now: () => NOW_MS,
      }),
      createSubscriptionHandlers({
        erased: false,
        source,
        store: subscriptions,
        now: () => NOW_MS,
      }),
    ),
  });
  const deliver = (type: string, id = 'evt_test_w1') => {
    const body = eventBody({
      id,
      type,
      data: {
        object: {
          id: 'in_test_0001',
          object: 'invoice',
          parent: { subscription_details: { subscription: 'sub_test_0001' } },
        },
      },
    });
    return handle({
      method: 'POST',
      headers: { 'stripe-signature': header(FAKE_SECRET, NOW_S, body) },
      rawBody: body,
    });
  };
  return { calls, state, db, subscriptions, events, logs, deliver };
}

describe.each(TYPES)('%s with the invoice handler and the subscription sync together', (type) => {
  it('runs both, in order, and records the event once', async () => {
    const { deliver, calls, db, subscriptions, events } = setup();
    expect(await deliver(type)).toEqual({
      status: 200,
      body: { received: true, outcome: 'applied' },
    });
    expect(calls).toEqual(['invoice', 'subscription']);
    expect(db.docs.get('stripeInvoices/in_test_0001')).toMatchObject({
      status: 'paid',
      subscriptionId: 'sub_test_0001',
    });
    expect(subscriptions.get('sub_test_0001')).toBeDefined();
    expect(events.size()).toBe(1);
    expect((await deliver(type)).body).toEqual({ received: true, duplicate: true });
    expect(calls).toHaveLength(2);
  });

  it('lets an invoice with no user id be skipped without blocking the subscription sync', async () => {
    const { deliver, db, subscriptions, events } = setup({
      invoice: () => Promise.resolve(invoice({ subscription_metadata: {} })),
    });
    expect((await deliver(type)).body).toEqual({ received: true, outcome: 'applied' });
    expect(db.docs.size).toBe(0);
    expect(subscriptions.get('sub_test_0001')).toBeDefined();
    expect(events.get('evt_test_w1')?.outcome).toBe('applied');
  });

  it('lets a subscription the sync skips not block the invoice document', async () => {
    const { deliver, db, subscriptions } = setup({ subscription: () => Promise.resolve(null) });
    expect((await deliver(type)).body).toEqual({ received: true, outcome: 'applied' });
    expect(db.docs.get('stripeInvoices/in_test_0001')).toBeDefined();
    expect(subscriptions.get('sub_test_0001')).toBeUndefined();
  });

  it('records the event as skipped when both handlers skip', async () => {
    const { deliver, db, events, logs } = setup({
      invoice: () => Promise.resolve(invoice({ subscription_metadata: {} })),
      subscription: () => Promise.resolve(null),
    });
    expect((await deliver(type)).body).toEqual({ received: true, outcome: 'skipped' });
    expect(db.docs.size).toBe(0);
    expect(events.get('evt_test_w1')?.outcome).toBe('skipped');
    expect(logs.at(-1)).toMatchObject({ code: 'skipped', reason: 'no_user_id' });
  });

  it('answers 500 and records nothing when the invoice handler fails, still runs the sync, and the retry runs both', async () => {
    const { deliver, state, calls, db, subscriptions, events } = setup({
      invoice: () => Promise.reject(new Error('stripe down')),
    });
    expect((await deliver(type)).status).toBe(500);
    expect(events.size()).toBe(0);
    expect(calls).toEqual(['invoice', 'subscription']);
    expect(subscriptions.get('sub_test_0001')).toBeDefined();
    delete state.invoice;
    expect((await deliver(type)).status).toBe(200);
    expect(db.docs.get('stripeInvoices/in_test_0001')).toBeDefined();
    expect(events.size()).toBe(1);
    expect(calls).toEqual(['invoice', 'subscription', 'invoice', 'subscription']);
  });

  it('answers 500 and records nothing when the sync fails, still writes the invoice, and the retry works', async () => {
    const { deliver, state, db, events } = setup({
      subscription: () => Promise.reject(new Error('stripe down')),
    });
    expect((await deliver(type)).status).toBe(500);
    expect(events.size()).toBe(0);
    expect(db.docs.get('stripeInvoices/in_test_0001')).toBeDefined();
    delete state.subscription;
    expect((await deliver(type)).status).toBe(200);
    expect(events.size()).toBe(1);
    expect(db.docs.size).toBe(1); // the second run wrote the same document again
  });
});
