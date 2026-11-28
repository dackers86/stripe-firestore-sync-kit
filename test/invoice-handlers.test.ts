import { describe, expect, it } from 'vitest';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { createWebhookHandler, type LogEntry } from '../src/webhook/handler.js';
import { createInvoiceHandlers } from '../src/invoices/handlers.js';
import { createFirestoreInvoiceStore } from '../src/invoices/firestore-invoice-store.js';
import type { InvoiceObject, InvoiceStripeClient } from '../src/invoices/types.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';
import { FAKE_SECRET, eventBody, header } from './support/sign.js';

const NOW_MS = Date.parse('2026-11-19T12:00:00Z');
const NOW_S = Math.floor(NOW_MS / 1000);
const DOC = 'stripeInvoices/in_test_0001';

function invoice(overrides: Partial<InvoiceObject> = {}): InvoiceObject {
  return {
    id: 'in_test_0001',
    status: 'paid',
    amount_due: 1900,
    amount_paid: 1900,
    currency: 'gbp',
    livemode: false,
    created: 1_798_765_000,
    customer: 'cus_test_0001',
    subscription: 'sub_test_0001',
    subscription_metadata: { firebaseUid: 'user_test_1' },
    ...overrides,
  };
}

function fakeStripe(answers: Record<string, InvoiceObject | Error>) {
  const calls: string[] = [];
  const client: InvoiceStripeClient = {
    invoices: {
      retrieve(id) {
        calls.push(id);
        const answer = answers[id];
        if (answer === undefined) return Promise.reject(new Error('no such invoice'));
        return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
      },
    },
  };
  return { client, calls, answers };
}

function setup(answers: Record<string, InvoiceObject | Error>, clock = { ms: NOW_MS }) {
  const stripe = fakeStripe(answers);
  const db = createFakePaymentDb();
  const logs: LogEntry[] = [];
  const events = createMemoryEventStore();
  const handle = createWebhookHandler({
    endpointSecret: FAKE_SECRET,
    store: events,
    handlers: createInvoiceHandlers({
      erased: false,
      stripe: stripe.client,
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
  return { stripe, db, logs, events, send, clock };
}

describe('invoice events', () => {
  it('fetches the invoice again and writes its state, not what the event body says', async () => {
    const { send, db, stripe } = setup({ in_test_0001: invoice() });
    const response = await send('evt_test_i1', 'invoice.paid', {
      id: 'in_test_0001',
      status: 'open',
      amount_paid: 0,
    });
    expect(response).toEqual({ status: 200, body: { received: true, outcome: 'applied' } });
    expect(stripe.calls).toEqual(['in_test_0001']);
    expect(db.docs.get(DOC)).toEqual({
      status: 'paid',
      amountDue: 1900,
      amountPaid: 1900,
      currency: 'gbp',
      firebaseUid: 'user_test_1',
      customerId: 'cus_test_0001',
      subscriptionId: 'sub_test_0001',
      paymentActionRequired: false,
      created: 1_798_765_000,
      observedAt: NOW_MS,
      revision: expect.any(String) as unknown,
    });
  });

  it('records a failed invoice payment from the fetched state', async () => {
    const open = invoice({ status: 'open', amount_paid: 0 });
    const { send, db } = setup({ in_test_0001: open });
    await send('evt_test_f1', 'invoice.payment_failed', { id: 'in_test_0001' });
    expect(db.docs.get(DOC)).toMatchObject({ status: 'open', amountPaid: 0, amountDue: 1900 });
  });

  it('writes an invoice with no subscription, leaving the subscription id out', async () => {
    const { send, db } = setup({
      in_test_0001: invoice({
        subscription: null,
        subscription_metadata: { firebaseUid: 'user_test_1' },
      }),
    });
    await send('evt_test_i2', 'invoice.paid', { id: 'in_test_0001' });
    expect(Object.keys(db.docs.get(DOC) ?? {})).not.toContain('subscriptionId');
  });

  it('does not fetch or write again for a duplicate delivery', async () => {
    const { send, db, stripe } = setup({ in_test_0001: invoice() });
    await send('evt_test_i1', 'invoice.paid', { id: 'in_test_0001' });
    expect((await send('evt_test_i1', 'invoice.paid', { id: 'in_test_0001' })).body).toEqual({
      received: true,
      duplicate: true,
    });
    expect(stripe.calls).toHaveLength(1);
    expect(db.transactions).toBe(2); // the revision and the write, once
  });

  it('keeps the paid state when a late failure event arrives afterwards', async () => {
    const { send, db, stripe, clock } = setup({
      in_test_0001: invoice({ status: 'open', amount_paid: 0 }),
    });
    await send('evt_test_f1', 'invoice.payment_failed', { id: 'in_test_0001' });
    stripe.answers['in_test_0001'] = invoice();
    clock.ms += 5_000;
    await send('evt_test_i1', 'invoice.paid', { id: 'in_test_0001' });
    clock.ms += 5_000;
    stripe.answers['in_test_0001'] = invoice({ status: 'open', amount_paid: 0 }); // a stale answer must not undo it
    await send('evt_test_f2', 'invoice.payment_failed', { id: 'in_test_0001' });
    expect(db.docs.get(DOC)).toMatchObject({ status: 'paid', amountPaid: 1900 });
  });

  it('skips an invoice with no user id, writing nothing, with a code', async () => {
    const { send, db, logs, events } = setup({
      in_test_0001: invoice({ subscription_metadata: {} }),
    });
    const response = await send('evt_test_n1', 'invoice.paid', { id: 'in_test_0001' });
    expect(response.body).toEqual({ received: true, outcome: 'skipped' });
    expect(db.docs.size).toBe(0);
    expect(events.get('evt_test_n1')?.outcome).toBe('skipped');
    expect(logs.at(-1)).toMatchObject({ code: 'skipped', reason: 'no_user_id' });
  });

  it('skips a live-mode object, a body with no invoice id and an id of the wrong shape, and a mismatched object', async () => {
    const { send, db, logs } = setup({
      in_test_0001: invoice({ livemode: true }),
      in_test_0002: invoice({ id: 'in_test_other' }),
    });
    await send('evt_test_l1', 'invoice.paid', { id: 'in_test_0001' });
    expect(logs.at(-1)).toMatchObject({ reason: 'live_object' });
    await send('evt_test_l2', 'invoice.paid', {});
    expect(logs.at(-1)).toMatchObject({ reason: 'no_invoice_id' });
    await send('evt_test_l3', 'invoice.paid', { id: 'pi_test_1' });
    expect(logs.at(-1)).toMatchObject({ reason: 'no_invoice_id' });
    await send('evt_test_l4', 'invoice.paid', { id: 'in_test_0002' });
    expect(logs.at(-1)).toMatchObject({ reason: 'object_mismatch' });
    expect(db.docs.size).toBe(0);
  });

  it('answers 500 and records nothing when the fetch or the write fails, and the retry works', async () => {
    const { send, db, events, stripe } = setup({ in_test_0001: new Error('stripe down') });
    expect((await send('evt_test_r1', 'invoice.paid', { id: 'in_test_0001' })).status).toBe(500);
    expect(events.size()).toBe(0);
    stripe.answers['in_test_0001'] = invoice();
    db.failNextCommit = new Error('store down');
    expect((await send('evt_test_r1', 'invoice.paid', { id: 'in_test_0001' })).status).toBe(500);
    expect(events.size()).toBe(0);
    expect((await send('evt_test_r1', 'invoice.paid', { id: 'in_test_0001' })).status).toBe(200);
    expect(db.docs.get(DOC)?.['status']).toBe('paid');
  });

  it('keeps no hosted invoice link, email, address or event body in the document', async () => {
    const { send, db } = setup({
      in_test_0001: {
        ...invoice(),
        hosted_invoice_url: 'https://example.test/i/x',
        customer_email: 'a@example.test',
      } as InvoiceObject,
    });
    await send('evt_test_p1', 'invoice.paid', {
      id: 'in_test_0001',
      customer_email: 'b@example.test',
    });
    expect(Object.keys(db.docs.get(DOC) ?? {}).sort()).toEqual([
      'amountDue',
      'amountPaid',
      'created',
      'currency',
      'customerId',
      'firebaseUid',
      'observedAt',
      'paymentActionRequired',
      'revision',
      'status',
      'subscriptionId',
    ]);
  });
});

describe('createInvoiceHandlers', () => {
  it('registers exactly the event types it handles and refuses an unusable client or store', () => {
    const ok = {
      erased: false as const,
      stripe: fakeStripe({}).client,
      invoices: createFirestoreInvoiceStore(createFakePaymentDb()),
    };
    expect(Object.keys(createInvoiceHandlers(ok)).sort()).toEqual([
      'invoice.finalized',
      'invoice.marked_uncollectible',
      'invoice.paid',
      'invoice.payment_action_required',
      'invoice.payment_failed',
      'invoice.voided',
    ]);
    expect(() => createInvoiceHandlers({ ...ok, stripe: {} as never })).toThrow(TypeError);
    expect(() => createInvoiceHandlers({ ...ok, invoices: {} as never })).toThrow(TypeError);
  });
});

/** A readable name for a value in a failure message. */
const label = (value: unknown): string =>
  value === undefined ? 'undefined' : JSON.stringify(value);

describe('invoice events with an unusual shape', () => {
  const build = () => {
    const retrieved: string[] = [];
    const previewed: string[] = [];
    const handlers = createInvoiceHandlers({
      erased: false,
      stripe: {
        invoices: {
          retrieve(id) {
            retrieved.push(id);
            return Promise.resolve(invoice());
          },
          createPreview(params) {
            previewed.push(params.subscription);
            return Promise.resolve(
              invoice({ id: 'in_preview', subscription: params.subscription }),
            );
          },
        },
      },
      invoices: createFirestoreInvoiceStore(createFakePaymentDb()),
      now: () => NOW_MS,
    });
    const event = (type: string, data: unknown) =>
      ({ id: 'evt_test_u1', type, livemode: false, created: 1, data }) as never;
    return { handlers, retrieved, previewed, event };
  };

  it('skips an invoice event whose data holds no usable object, and fetches nothing', async () => {
    const t = build();
    const paid = t.handlers['invoice.paid'];
    for (const data of [
      undefined,
      null,
      'text',
      {},
      { object: null },
      { object: 'text' },
      { object: {} },
    ]) {
      expect(await paid?.(t.event('invoice.paid', data)), label(data)).toMatchObject({
        skipped: expect.any(String) as string,
      });
    }
    expect(t.retrieved).toEqual([]);
  });

  it('finds the subscription of an upcoming invoice at the top level or under the parent, and skips any other shape', async () => {
    const t = build();
    const upcoming = t.handlers['invoice.upcoming'];
    for (const data of [
      undefined,
      null,
      {},
      { object: 'text' },
      { object: { subscription: 'bad' } },
      { object: { parent: 'text' } },
      { object: { parent: { subscription_details: null } } },
    ]) {
      expect(await upcoming?.(t.event('invoice.upcoming', data)), label(data)).toEqual({
        skipped: 'no_subscription_id',
      });
    }
    await upcoming?.(t.event('invoice.upcoming', { object: { subscription: 'sub_top1' } }));
    await upcoming?.(
      t.event('invoice.upcoming', {
        object: { parent: { subscription_details: { subscription: 'sub_nested1' } } },
      }),
    );
    expect(t.previewed).toEqual(['sub_top1', 'sub_nested1']);
  });
});
