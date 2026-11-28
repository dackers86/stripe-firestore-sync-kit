import { describe, expect, it, vi } from 'vitest';
import { createInvoiceHandlers } from '../src/invoices/handlers.js';
import type { InvoiceObject, InvoiceStripeClient } from '../src/invoices/types.js';
import { createMemorySubscriptionStore } from '../src/subscriptions/memory-store.js';
import { createSubscriptionHandlers } from '../src/subscriptions/sync.js';
import { composeHandlers } from '../src/webhook/compose.js';
import { createWebhookHandler, type EventHandler, type LogEntry } from '../src/webhook/handler.js';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { FAKE_SECRET, eventBody, header } from './support/sign.js';

const NOW_MS = Date.parse('2026-11-26T12:00:00Z');
const UID = 'uid-on-customer-only';
const CUSTOMER = 'cus_test_customer_only';

/** An invoice whose subscription carries no user id: only the Stripe customer does. */
const INVOICE: InvoiceObject = {
  id: 'in_test_0001',
  status: 'paid',
  amount_due: 1900,
  amount_paid: 1900,
  currency: 'gbp',
  livemode: false,
  created: 1_798_765_000,
  customer: CUSTOMER,
  subscription: 'sub_test_0001',
  subscription_metadata: {},
};

function setup(options: { composed: boolean }) {
  const apply = vi.fn(() => Promise.resolve('written'));
  const customers = { retrieve: vi.fn() };
  const createPreview = vi.fn(() => Promise.resolve({ ...INVOICE, status: 'draft' }));
  const stripe = {
    invoices: { retrieve: () => Promise.resolve(INVOICE), createPreview },
    customers,
  } as unknown as InvoiceStripeClient;
  const subscriptions = createMemorySubscriptionStore();
  const invoiceHandlers = createInvoiceHandlers({
    erased: false,
    stripe,
    invoices: { revision: () => Promise.resolve('absent'), apply } as never,
  });
  const subscriptionHandlers = createSubscriptionHandlers({
    erased: false,
    // The sync reads the user id from the customer, so it stores the subscription.
    source: {
      retrieve: () =>
        Promise.resolve({
          id: 'sub_test_0001',
          customerId: CUSTOMER,
          uid: UID,
          status: 'active',
          priceIds: ['price_test_1'],
          currentPeriodEnd: 1_800_000_000,
          cancelAtPeriodEnd: false,
          livemode: false,
        }),
    },
    store: subscriptions,
  });
  const handlers: Record<string, EventHandler> = options.composed
    ? composeHandlers(invoiceHandlers, subscriptionHandlers)
    : invoiceHandlers;
  const events = createMemoryEventStore();
  const logs: LogEntry[] = [];
  const handle = createWebhookHandler({
    endpointSecret: FAKE_SECRET,
    store: events,
    handlers,
    now: () => NOW_MS,
    log: (entry) => logs.push(entry),
  });
  const deliver = (type: string) => {
    const parent = { subscription_details: { subscription: 'sub_test_0001' } };
    const object = type === 'invoice.upcoming' ? { parent } : { id: INVOICE.id, parent };
    const rawBody = eventBody({ id: 'evt_test_0001', type, data: { object } });
    return handle({
      method: 'POST',
      headers: { 'stripe-signature': header(FAKE_SECRET, NOW_MS / 1000, rawBody) },
      rawBody,
    });
  };
  return { apply, customers, events, logs, subscriptions, deliver };
}

describe('an invoice whose user id is only on the Stripe customer', () => {
  for (const type of ['invoice.paid', 'invoice.payment_failed']) {
    it(`${type}: no invoice is written and the customer is never asked for a user id`, async () => {
      const t = setup({ composed: true });
      expect((await t.deliver(type)).status).toBe(200);
      expect(t.apply).not.toHaveBeenCalled();
      expect(t.customers.retrieve).not.toHaveBeenCalled();
      expect(t.subscriptions.get('sub_test_0001')?.uid).toBe(UID);
    });

    it(`${type}: composed with the subscription sync, the skip is logged although the event is applied`, async () => {
      const t = setup({ composed: true });
      await t.deliver(type);
      expect(t.events.get('evt_test_0001')?.outcome).toBe('applied');
      expect(t.logs).toContainEqual({
        code: 'handler_skipped',
        reason: 'no_user_id',
        eventId: 'evt_test_0001',
        type,
      });
    });
  }

  for (const type of ['invoice.paid', 'invoice.finalized', 'invoice.upcoming']) {
    it(`${type}: on its own the event is recorded as skipped with no_user_id`, async () => {
      const t = setup({ composed: false });
      expect((await t.deliver(type)).body).toEqual({ received: true, outcome: 'skipped' });
      expect(t.events.get('evt_test_0001')).toMatchObject({
        outcome: 'skipped',
        skipCode: 'no_user_id',
      });
      expect(t.logs.at(-1)).toMatchObject({ code: 'skipped', reason: 'no_user_id' });
      expect(t.apply).not.toHaveBeenCalled();
    });
  }

  it('puts no user, customer, subscription or invoice id and no amount in any log line', async () => {
    for (const composed of [true, false]) {
      const t = setup({ composed });
      await t.deliver('invoice.paid');
      const text = JSON.stringify(t.logs);
      for (const value of [UID, CUSTOMER, 'sub_test_0001', INVOICE.id, '1900']) {
        expect(text, value).not.toContain(value);
      }
    }
  });
});
