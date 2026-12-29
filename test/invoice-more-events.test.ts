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
const UPCOMING_DOC = 'stripeInvoices/upcoming_sub_test_0001';

/** What the Stripe SDK throws when a subscription has no next invoice to preview. */
const noUpcoming = (): Error =>
  Object.assign(new Error('No upcoming invoices for customer'), {
    code: 'invoice_upcoming_none',
    statusCode: 404,
  });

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

const preview = (over: Partial<InvoiceObject> = {}): InvoiceObject =>
  invoice({ id: 'upcoming_in_test_0001', status: 'draft', ...over });

function setup(options: { retrieved?: InvoiceObject; previewed?: InvoiceObject | Error } = {}) {
  /** `during` runs once, while the next fetch is on its way back with what it already read. */
  const state: {
    retrieved: InvoiceObject;
    previewed: InvoiceObject | Error;
    during?: () => Promise<unknown>;
  } = {
    retrieved: options.retrieved ?? invoice(),
    previewed: options.previewed ?? preview(),
  };
  const answered = async (seen: InvoiceObject): Promise<InvoiceObject> => {
    const during = state.during;
    delete state.during;
    await during?.();
    return seen;
  };
  const calls: string[] = [];
  const client: InvoiceStripeClient = {
    invoices: {
      retrieve(id) {
        calls.push(`retrieve ${id}`);
        return answered(state.retrieved);
      },
      createPreview(params) {
        calls.push(`preview ${params.subscription}`);
        const previewed = state.previewed;
        if (!(previewed instanceof Error)) return answered(previewed);
        const during = state.during;
        delete state.during;
        return (during?.() ?? Promise.resolve()).then(() => Promise.reject(previewed));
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
      erased: false,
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

const upcomingObject = {
  object: 'invoice',
  parent: { subscription_details: { subscription: 'sub_test_0001' } },
};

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
    t.state.during = async () => {
      t.state.retrieved = invoice({ amount_due: 2500 });
      await t.send('evt_test_f2', 'invoice.payment_failed', { id: 'in_test_0001' });
    };
    await t.send('evt_test_a1', 'invoice.finalized', { id: 'in_test_0001' });
    expect(t.db.docs.get(DOC)).toMatchObject({ amountDue: 2500 });
  });
});

describe('invoice.payment_action_required', () => {
  it('records the invoice as open with a payment action required', async () => {
    const t = setup();
    await t.send('evt_test_r1', 'invoice.payment_action_required', { id: 'in_test_0001' });
    expect(t.db.docs.get(DOC)).toMatchObject({ status: 'open', paymentActionRequired: true });
  });

  it('stays pending when invoice.payment_failed follows on the open invoice, and stops when invoice.paid arrives', async () => {
    const t = setup();
    await t.send('evt_test_r1', 'invoice.payment_action_required', { id: 'in_test_0001' });
    t.clock.ms += 1_000;
    await t.send('evt_test_f1', 'invoice.payment_failed', { id: 'in_test_0001' });
    expect(t.db.docs.get(DOC)).toMatchObject({ status: 'open', paymentActionRequired: true });
    t.state.retrieved = invoice({ status: 'paid', amount_paid: 1900 });
    t.clock.ms += 1_000;
    await t.send('evt_test_p1', 'invoice.paid', { id: 'in_test_0001' });
    expect(t.db.docs.get(DOC)).toMatchObject({ status: 'paid', paymentActionRequired: false });
  });

  it('records invoice.payment_failed without a stored flag as not pending, and keeps the other fields it fetched', async () => {
    const t = setup();
    await t.send('evt_test_f1', 'invoice.payment_failed', { id: 'in_test_0001' });
    expect(t.db.docs.get(DOC)).toMatchObject({
      status: 'open',
      amountDue: 1900,
      paymentActionRequired: false,
    });
  });

  it('does not keep the flag for invoice.payment_failed when the fetched invoice is no longer open', async () => {
    const t = setup();
    await t.send('evt_test_r1', 'invoice.payment_action_required', { id: 'in_test_0001' });
    t.state.retrieved = invoice({ status: 'uncollectible' });
    t.clock.ms += 1_000;
    await t.send('evt_test_f1', 'invoice.payment_failed', { id: 'in_test_0001' });
    expect(t.db.docs.get(DOC)).toMatchObject({
      status: 'uncollectible',
      paymentActionRequired: false,
    });
  });

  it('arriving after the invoice was paid changes nothing', async () => {
    const t = setup({ retrieved: invoice({ status: 'paid', amount_paid: 1900 }) });
    await t.send('evt_test_p1', 'invoice.paid', { id: 'in_test_0001' });
    // Stripe answers paid again: the event type alone must not raise the flag on a paid invoice
    t.clock.ms += 5_000;
    await t.send('evt_test_r1', 'invoice.payment_action_required', { id: 'in_test_0001' });
    expect(t.db.docs.get(DOC)).toMatchObject({ status: 'paid', paymentActionRequired: false });
  });

  it('never marks a voided or uncollectible invoice as needing a payment action', async () => {
    for (const status of ['void', 'uncollectible']) {
      const t = setup({ retrieved: invoice({ status }) });
      await t.send('evt_test_r1', 'invoice.payment_action_required', { id: 'in_test_0001' });
      expect(t.db.docs.get(DOC)).toMatchObject({ status, paymentActionRequired: false });
    }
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

describe('invoice.upcoming', () => {
  it('previews the next invoice for the subscription and records it under its own document, never as the event says', async () => {
    const t = setup({ previewed: preview({ amount_due: 2400 }) });
    const response = await t.send('evt_test_u1', 'invoice.upcoming', {
      ...upcomingObject,
      amount_due: 1,
      id: null,
    });
    expect(response.body).toEqual({ received: true, outcome: 'applied' });
    expect(t.calls).toEqual(['preview sub_test_0001']);
    expect(t.db.docs.get(UPCOMING_DOC)).toEqual({
      status: 'upcoming',
      amountDue: 2400,
      amountPaid: 0,
      currency: 'gbp',
      firebaseUid: 'user_test_1',
      customerId: 'cus_test_0001',
      subscriptionId: 'sub_test_0001',
      created: 1_798_765_000,
      observedAt: NOW_MS,
      paymentActionRequired: false,
      revision: expect.any(String) as unknown,
    });
    expect(t.db.docs.has(DOC)).toBe(false);
  });

  it('takes the subscription id from the event object too when the older shape is sent', async () => {
    const t = setup();
    await t.send('evt_test_u1', 'invoice.upcoming', {
      object: 'invoice',
      subscription: 'sub_test_0001',
    });
    expect(t.calls).toEqual(['preview sub_test_0001']);
  });

  it('writes nothing for an event without a usable subscription id', async () => {
    const t = setup();
    for (const object of [
      {},
      { subscription: 7 },
      { subscription: 'x' },
      { parent: null },
      { subscription: 'sub_ bad' },
    ]) {
      await t.send(`evt_test_${String(Math.random()).slice(2, 8)}`, 'invoice.upcoming', object);
    }
    expect(t.calls).toEqual([]);
    expect(t.db.docs.size).toBe(0);
    expect(
      t.logs.filter((l) => l.code === 'skipped').every((l) => l.reason === 'no_subscription_id'),
    ).toBe(true);
  });

  it('skips a preview of another subscription, a live one or one with no user id', async () => {
    for (const [previewed, reason] of [
      [preview({ subscription: 'sub_other' }), 'object_mismatch'],
      [preview({ livemode: true }), 'live_object'],
      [preview({ subscription_metadata: null }), 'no_user_id'],
    ] as const) {
      const t = setup({ previewed });
      await t.send('evt_test_u1', 'invoice.upcoming', upcomingObject);
      expect(t.db.docs.size).toBe(0);
      expect(t.logs.at(-1)).toMatchObject({ code: 'skipped', reason });
    }
  });

  it('answers 500 and records nothing when Stripe fails, so the retry runs again and works', async () => {
    const t = setup({ previewed: new Error('stripe down') });
    expect((await t.send('evt_test_u1', 'invoice.upcoming', upcomingObject)).status).toBe(500);
    expect(t.db.docs.size).toBe(0);
    t.state.previewed = preview();
    expect((await t.send('evt_test_u1', 'invoice.upcoming', upcomingObject)).status).toBe(200);
    expect(t.db.docs.get(UPCOMING_DOC)).toMatchObject({ status: 'upcoming' });
  });

  it('is repeat-safe and out-of-order-safe: a later preview replaces an earlier one, an earlier fetch never replaces a later one', async () => {
    const t = setup({ previewed: preview({ amount_due: 2400 }) });
    await t.send('evt_test_u1', 'invoice.upcoming', upcomingObject);
    expect((await t.send('evt_test_u1', 'invoice.upcoming', upcomingObject)).body).toEqual({
      received: true,
      duplicate: true,
    });
    expect(t.calls).toHaveLength(1);
    t.state.previewed = preview({ amount_due: 2900 });
    t.clock.ms += 10_000;
    await t.send('evt_test_u2', 'invoice.upcoming', upcomingObject);
    expect(t.db.docs.get(UPCOMING_DOC)).toMatchObject({
      amountDue: 2900,
      observedAt: NOW_MS + 10_000,
    });
    // a slow delivery whose fetch began before the next one is written
    t.state.previewed = preview({ amount_due: 1000 });
    t.state.during = async () => {
      t.state.previewed = preview({ amount_due: 3100 });
      await t.send('evt_test_u4', 'invoice.upcoming', upcomingObject);
    };
    await t.send('evt_test_u3', 'invoice.upcoming', upcomingObject);
    expect(t.db.docs.get(UPCOMING_DOC)).toMatchObject({ amountDue: 3100 });
  });

  it('removes a stored preview when Stripe has no next invoice, and keeps a preview written after the removal', async () => {
    const t = setup();
    await t.send('evt_test_u1', 'invoice.upcoming', upcomingObject);
    expect(t.db.docs.has(UPCOMING_DOC)).toBe(true);
    t.state.previewed = noUpcoming();
    t.clock.ms += 10_000;
    expect((await t.send('evt_test_u2', 'invoice.upcoming', upcomingObject)).body).toEqual({
      received: true,
      outcome: 'applied',
    });
    expect(t.db.docs.has(UPCOMING_DOC)).toBe(false);
    t.state.previewed = preview({ amount_due: 2900 });
    t.clock.ms += 10_000;
    await t.send('evt_test_u3', 'invoice.upcoming', upcomingObject);
    expect(t.db.docs.get(UPCOMING_DOC)).toMatchObject({ amountDue: 2900 });
  });

  it('never removes a preview written after its own fetch began, and fetches again', async () => {
    const t = setup({ previewed: preview({ amount_due: 2400 }) });
    await t.send('evt_test_u1', 'invoice.upcoming', upcomingObject);
    t.state.previewed = noUpcoming();
    t.state.during = async () => {
      t.state.previewed = preview({ amount_due: 3100 });
      await t.send('evt_test_u3', 'invoice.upcoming', upcomingObject);
    };
    await t.send('evt_test_u2', 'invoice.upcoming', upcomingObject);
    expect(t.db.docs.get(UPCOMING_DOC)).toMatchObject({ amountDue: 3100 });
  });

  it('does not bring a removed preview back from a fetch that began before the removal', async () => {
    const t = setup({ previewed: preview({ amount_due: 2400 }) });
    await t.send('evt_test_u1', 'invoice.upcoming', upcomingObject);
    t.state.previewed = preview({ amount_due: 1000 });
    t.state.during = async () => {
      t.state.previewed = noUpcoming();
      await t.send('evt_test_u3', 'invoice.upcoming', upcomingObject);
    };
    await t.send('evt_test_u2', 'invoice.upcoming', upcomingObject);
    expect(t.db.docs.has(UPCOMING_DOC)).toBe(false);
  });

  it('records the event as skipped when Stripe has no next invoice and no preview is stored', async () => {
    const t = setup({ previewed: noUpcoming() });
    expect((await t.send('evt_test_u1', 'invoice.upcoming', upcomingObject)).body).toEqual({
      received: true,
      outcome: 'skipped',
    });
    expect(t.logs.at(-1)).toMatchObject({ code: 'skipped', reason: 'no_upcoming_invoice' });
    expect(t.db.docs.size).toBe(0);
  });

  it('is not registered when the Stripe client cannot preview an invoice', () => {
    const client: InvoiceStripeClient = {
      invoices: { retrieve: () => Promise.resolve(invoice()) },
    };
    const handlers = createInvoiceHandlers({
      erased: false,
      stripe: client,
      invoices: createFirestoreInvoiceStore(createFakePaymentDb()),
    });
    expect(Object.keys(handlers).sort()).toEqual([
      'invoice.finalized',
      'invoice.marked_uncollectible',
      'invoice.paid',
      'invoice.payment_action_required',
      'invoice.payment_failed',
      'invoice.voided',
    ]);
  });
});
