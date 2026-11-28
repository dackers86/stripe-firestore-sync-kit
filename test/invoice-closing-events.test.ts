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

const invoice = (over: Partial<InvoiceObject> = {}): InvoiceObject => ({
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
});

function setup(first: InvoiceObject = invoice()) {
  /** `during` runs once, while the next fetch is on its way back with what it already read. */
  const state: { retrieved: InvoiceObject; error?: Error; during?: () => Promise<unknown> } = {
    retrieved: first,
  };
  const calls: string[] = [];
  const client: InvoiceStripeClient = {
    invoices: {
      async retrieve(id) {
        calls.push(id);
        if (state.error) throw state.error;
        const seen = state.retrieved;
        const during = state.during;
        delete state.during;
        await during?.();
        return seen;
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
  const send = (
    id: string,
    type: string,
    object: Record<string, unknown> = { id: 'in_test_0001', object: 'invoice' },
  ) => {
    const body = eventBody({ id, type, data: { object } });
    return handle({
      method: 'POST',
      headers: { 'stripe-signature': header(FAKE_SECRET, NOW_S, body) },
      rawBody: body,
    });
  };
  return { state, calls, db, logs, send, clock };
}

describe.each([
  ['invoice.voided', 'void'],
  ['invoice.marked_uncollectible', 'uncollectible'],
] as const)('%s', (type, status) => {
  it(`fetches the invoice again and records its state (${status}), not what the event body says`, async () => {
    const t = setup(invoice({ status }));
    const response = await t.send('evt_test_c1', type, {
      id: 'in_test_0001',
      status: 'paid',
      amount_paid: 1900,
    });
    expect(response.body).toEqual({ received: true, outcome: 'applied' });
    expect(t.calls).toEqual(['in_test_0001']);
    expect(t.db.docs.get(DOC)).toMatchObject({
      status,
      amountDue: 1900,
      amountPaid: 0,
      firebaseUid: 'user_test_1',
      paymentActionRequired: false,
      observedAt: NOW_MS,
    });
  });

  it('clears the payment action flag that an earlier event set', async () => {
    const t = setup(invoice());
    await t.send('evt_test_r1', 'invoice.payment_action_required');
    expect(t.db.docs.get(DOC)).toMatchObject({ paymentActionRequired: true });
    t.state.retrieved = invoice({ status });
    t.clock.ms += 1_000;
    await t.send('evt_test_c1', type);
    expect(t.db.docs.get(DOC)).toMatchObject({ status, paymentActionRequired: false });
  });

  it('is repeat-safe: a repeat delivery fetches and writes nothing more', async () => {
    const t = setup(invoice({ status }));
    await t.send('evt_test_c1', type);
    expect((await t.send('evt_test_c1', type)).body).toEqual({ received: true, duplicate: true });
    expect(t.calls).toHaveLength(1);
    expect(t.db.transactions).toBe(2); // the revision and the write, once
  });

  it('keeps a newer state when a fetch that began before it is written later (out of order)', async () => {
    const t = setup(invoice({ status: 'open' }));
    t.state.during = async () => {
      t.state.retrieved = invoice({ status });
      await t.send('evt_test_c1', type);
    };
    await t.send('evt_test_f1', 'invoice.payment_failed');
    expect(t.db.docs.get(DOC)).toMatchObject({ status });
  });

  it('skips an invoice that is not test mode, has no user id or is not the one named, writing nothing', async () => {
    for (const [over, reason] of [
      [{ livemode: true }, 'live_object'],
      [{ subscription_metadata: {} }, 'no_user_id'],
      [{ id: 'in_other' }, 'object_mismatch'],
    ] as const) {
      const t = setup(invoice({ status, ...over }));
      await t.send('evt_test_c1', type);
      expect(t.db.docs.size, reason).toBe(0);
      expect(t.logs.at(-1), reason).toMatchObject({ code: 'skipped', reason });
    }
  });

  it('answers 500 and records nothing when Stripe fails, and the retry works', async () => {
    const t = setup(invoice({ status }));
    t.state.error = new Error('stripe down');
    expect((await t.send('evt_test_c1', type)).status).toBe(500);
    expect(t.db.docs.size).toBe(0);
    delete t.state.error;
    expect((await t.send('evt_test_c1', type)).status).toBe(200);
    expect(t.db.docs.get(DOC)).toMatchObject({ status });
  });
});

describe('the closing states', () => {
  it('keeps a voided invoice void when a later fetch shows an older state (open)', async () => {
    const t = setup(invoice({ status: 'void' }));
    await t.send('evt_test_v1', 'invoice.voided');
    t.state.retrieved = invoice({ status: 'open' });
    t.clock.ms += 5_000; // a later fetch that still shows an older state must not undo the void
    await t.send('evt_test_f1', 'invoice.finalized');
    expect(t.db.docs.get(DOC)).toMatchObject({ status: 'void', amountPaid: 0 });
  });

  it('lets an uncollectible invoice be paid or voided afterwards, as Stripe allows', async () => {
    const t = setup(invoice({ status: 'uncollectible' }));
    await t.send('evt_test_u1', 'invoice.marked_uncollectible');
    t.state.retrieved = invoice({ status: 'paid', amount_paid: 1900 });
    t.clock.ms += 5_000;
    await t.send('evt_test_p1', 'invoice.paid');
    expect(t.db.docs.get(DOC)).toMatchObject({ status: 'paid', amountPaid: 1900 });
    const v = setup(invoice({ status: 'uncollectible' }));
    await v.send('evt_test_u1', 'invoice.marked_uncollectible');
    v.state.retrieved = invoice({ status: 'void' });
    v.clock.ms += 5_000;
    await v.send('evt_test_v1', 'invoice.voided');
    expect(v.db.docs.get(DOC)).toMatchObject({ status: 'void' });
  });

  it('registers the two events next to the others', () => {
    const noop = (): never => {
      throw new Error('x');
    };
    const handlers = createInvoiceHandlers({
      erased: false,
      stripe: { invoices: { retrieve: noop } },
      invoices: { revision: () => Promise.resolve('absent'), apply: noop },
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
