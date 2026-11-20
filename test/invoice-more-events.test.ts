import { describe, expect, it } from 'vitest';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { createWebhookHandler, type LogEntry } from '../src/webhook/handler.js';
import { createInvoiceHandlers } from '../src/invoices/handlers.js';
import { createFirestoreInvoiceStore } from '../src/invoices/firestore-invoice-store.js';
import type { InvoiceObject, InvoiceStripeClient } from '../src/invoices/types.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';
import { FAKE_SECRET, eventBody, header } from './support/sign.js';

const NOW_MS = Date.parse('2026-11-20T12:00:00Z');
const NOW_S = Math.floor(NOW_MS / 1000);
const DOC = 'stripeInvoices/in_test_0001';

function invoice(over: Partial<InvoiceObject> = {}): InvoiceObject {
  return {
    id: 'in_test_0001',
    status: 'open',
    amount_due: 1900,
    amount_paid: 0,
    currency: 'gbp',
    livemode: false,
    created: 1_798_765_000,
    customer: 'cus_test_0001',
    subscription: 'sub_test_0001',
    subscription_metadata: { firebaseUid: 'user_test_1' },
    ...over,
  };
}

function setup(options: { retrieved?: InvoiceObject } = {}) {
  const state = {
    retrieved: options.retrieved ?? invoice(),
  };
  const calls: string[] = [];
  const client: InvoiceStripeClient = {
    invoices: {
      retrieve(id) {
        calls.push(`retrieve ${id}`);
        return Promise.resolve(state.retrieved);
      },
    },
  };
  const clock = { ms: NOW_MS };
  const db = createFakePaymentDb();
  const logs: LogEntry[] = [];
  const handle = createWebhookHandler({
    endpointSecret: FAKE_SECRET,
    store: createMemoryEventStore(),
    handlers: createInvoiceHandlers({
      stripe: client,
      invoices: createFirestoreInvoiceStore(db),
      now: () => clock.ms,
    }),
    now: () => clock.ms,
    log: (entry) => logs.push(entry),
  });
  const send = (id: string, type: string, object: Record<string, unknown>) => {
    const body = eventBody({ id, type, data: { object } });
    return handle({
      method: 'POST',
      headers: { 'stripe-signature': header(FAKE_SECRET, NOW_S, body) },
      rawBody: body,
    });
  };
  return { state, calls, db, logs, send, clock };
}

describe('invoice.finalized', () => {
  it('fetches the invoice again and records it as open, without a payment action', async () => {
    const t = setup();
    const response = await t.send('evt_test_a1', 'invoice.finalized', {
      id: 'in_test_0001',
      status: 'paid',
    });
    expect(response.body).toEqual({ received: true, outcome: 'applied' });
    expect(t.calls).toEqual(['retrieve in_test_0001']);
    expect(t.db.docs.get(DOC)).toMatchObject({
      status: 'open',
      amountDue: 1900,
      firebaseUid: 'user_test_1',
      paymentActionRequired: false,
      observedAt: NOW_MS,
    });
  });

  it('does not undo a paid invoice when it arrives late, and does not fetch again for a repeat delivery', async () => {
    const t = setup({ retrieved: invoice({ status: 'paid', amount_paid: 1900 }) });
    await t.send('evt_test_p1', 'invoice.paid', { id: 'in_test_0001' });
    t.state.retrieved = invoice(); // a late event, and Stripe's answer now older than the paid state
    t.clock.ms += 5_000;
    await t.send('evt_test_a1', 'invoice.finalized', { id: 'in_test_0001' });
    expect(t.db.docs.get(DOC)).toMatchObject({ status: 'paid', amountPaid: 1900 });
    expect((await t.send('evt_test_a1', 'invoice.finalized', { id: 'in_test_0001' })).body).toEqual(
      { received: true, duplicate: true },
    );
    expect(t.calls).toHaveLength(2);
  });

  it('keeps a newer stored state when an event fetched earlier is written later', async () => {
    const t = setup();
    await t.send('evt_test_f2', 'invoice.payment_failed', { id: 'in_test_0001' });
    t.clock.ms -= 60_000; // the clock of a slow delivery: its fetch began before the stored one
    await t.send('evt_test_a1', 'invoice.finalized', { id: 'in_test_0001' });
    expect(t.db.docs.get(DOC)).toMatchObject({ observedAt: NOW_MS });
  });
});

describe('invoice.payment_action_required', () => {
  it('records the invoice as open with a payment action required', async () => {
    const t = setup();
    await t.send('evt_test_r1', 'invoice.payment_action_required', { id: 'in_test_0001' });
    expect(t.db.docs.get(DOC)).toMatchObject({ status: 'open', paymentActionRequired: true });
  });

  it('is cleared by the invoice.paid and invoice.payment_failed that follow', async () => {
    const t = setup();
    await t.send('evt_test_r1', 'invoice.payment_action_required', { id: 'in_test_0001' });
    t.clock.ms += 1_000;
    await t.send('evt_test_f1', 'invoice.payment_failed', { id: 'in_test_0001' });
    expect(t.db.docs.get(DOC)).toMatchObject({ paymentActionRequired: false });
    t.clock.ms += 1_000;
    await t.send('evt_test_r2', 'invoice.payment_action_required', { id: 'in_test_0001' });
    t.state.retrieved = invoice({ status: 'paid', amount_paid: 1900 });
    t.clock.ms += 1_000;
    await t.send('evt_test_p1', 'invoice.paid', { id: 'in_test_0001' });
    expect(t.db.docs.get(DOC)).toMatchObject({ status: 'paid', paymentActionRequired: false });
  });

  it('arriving after the invoice was paid changes nothing', async () => {
    const t = setup({ retrieved: invoice({ status: 'paid', amount_paid: 1900 }) });
    await t.send('evt_test_p1', 'invoice.paid', { id: 'in_test_0001' });
    t.state.retrieved = invoice();
    t.clock.ms += 5_000;
    await t.send('evt_test_r1', 'invoice.payment_action_required', { id: 'in_test_0001' });
    expect(t.db.docs.get(DOC)).toMatchObject({
      status: 'paid',
      paymentActionRequired: false,
      observedAt: NOW_MS,
    });
  });

  it('a finalized event that is processed after an action-required event clears the flag: the later fetch wins', async () => {
    const t = setup();
    await t.send('evt_test_r1', 'invoice.payment_action_required', { id: 'in_test_0001' });
    t.clock.ms += 1_000;
    await t.send('evt_test_a1', 'invoice.finalized', { id: 'in_test_0001' });
    expect(t.db.docs.get(DOC)).toMatchObject({ status: 'open', paymentActionRequired: false });
  });

  it('skips an invoice that is not test mode or has no user id, writing nothing', async () => {
    const live = setup({ retrieved: invoice({ livemode: true }) });
    await live.send('evt_test_r1', 'invoice.payment_action_required', { id: 'in_test_0001' });
    const anon = setup({ retrieved: invoice({ subscription_metadata: {} }) });
    await anon.send('evt_test_r1', 'invoice.finalized', { id: 'in_test_0001' });
    expect(live.db.docs.size + anon.db.docs.size).toBe(0);
    expect(live.logs.at(-1)).toMatchObject({ code: 'skipped', reason: 'live_object' });
    expect(anon.logs.at(-1)).toMatchObject({ code: 'skipped', reason: 'no_user_id' });
  });
});
