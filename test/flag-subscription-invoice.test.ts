import { describe, expect, it } from 'vitest';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { createWebhookHandler } from '../src/webhook/handler.js';
import { createFlagHandlers } from '../src/payments/flag-handlers.js';
import { createFirestorePaymentFlagStore } from '../src/payments/firestore-payment-flags.js';
import type {
  ChargeObject,
  DisputeObject,
  FlagStripeClient,
  PaymentIntentObject,
} from '../src/payments/types.js';
import type { ErasedUserStore } from '../src/erasure/erased-types.js';
import type { InvoiceObject } from '../src/invoices/types.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';
import { FAKE_SECRET, eventBody, header } from './support/sign.js';

const NOW_MS = Date.parse('2026-11-19T12:00:00Z');
const NOW_S = Math.floor(NOW_MS / 1000);
const INVOICE_DOC = 'stripeInvoices/in_test_0001';
const INVOICE_DOC_DATA = {
  status: 'paid',
  firebaseUid: 'user_test_1',
  subscriptionId: 'sub_test_1',
};

// A subscription invoice's payment: the payment intent carries no user id (only payment mode writes it).
const intent: PaymentIntentObject = {
  id: 'pi_test_0001',
  status: 'succeeded',
  amount: 1900,
  currency: 'gbp',
  livemode: false,
  created: 1,
  customer: 'cus_test_1',
  metadata: {},
};
const charge = (o: Partial<ChargeObject> = {}): ChargeObject => ({
  id: 'ch_test_0001',
  payment_intent: 'pi_test_0001',
  created: NOW_S - 3600,
  amount: 1900,
  amount_refunded: 500,
  refunded: false,
  livemode: false,
  ...o,
});
const dispute: DisputeObject = {
  id: 'dp_test_0001',
  charge: 'ch_test_0001',
  created: NOW_S - 3600,
  payment_intent: 'pi_test_0001',
  livemode: false,
  status: 'needs_response',
};
const invoice = (o: Partial<InvoiceObject> = {}): InvoiceObject => ({
  id: 'in_test_0001',
  status: 'paid',
  amount_due: 1900,
  amount_paid: 1900,
  currency: 'gbp',
  livemode: false,
  created: 1,
  customer: 'cus_test_1',
  subscription: 'sub_test_1',
  subscription_metadata: { firebaseUid: 'user_test_1' },
  ...o,
});

const erasedStore: ErasedUserStore = {
  isErased: () => Promise.resolve(true),
  mark: () => Promise.resolve(),
  clear: () => Promise.resolve(),
};

function setup(
  options: {
    invoiceAnswer?: InvoiceObject | null | Error;
    withInvoiceDoc?: boolean;
    withLookup?: boolean;
    erased?: boolean;
    /** Seconds since the epoch: when the PaymentIntent was created (the invoice's finalisation, not the payment). */
    intentCreated?: number;
    /** Seconds since the epoch: when the charge was made, which is the payment's own time. Defaults to `intentCreated`. */
    chargeCreated?: number;
  } = {},
) {
  const calls: string[] = [];
  const answer = 'invoiceAnswer' in options ? options.invoiceAnswer : invoice();
  const chargeCreated = options.chargeCreated ?? options.intentCreated ?? NOW_S - 3600;
  const stripe: FlagStripeClient = {
    charges: { retrieve: () => Promise.resolve(charge({ created: chargeCreated })) },
    disputes: { retrieve: () => Promise.resolve({ ...dispute, created: chargeCreated }) },
    paymentIntents: {
      retrieve: () =>
        Promise.resolve(
          options.intentCreated === undefined
            ? intent
            : { ...intent, created: options.intentCreated },
        ),
    },
    ...(options.withLookup === false
      ? {}
      : {
          invoices: {
            forPayment: (id: string) => {
              calls.push(`invoice-for:${id}`);
              return answer instanceof Error
                ? Promise.reject(answer)
                : Promise.resolve(answer ?? null);
            },
          },
        }),
  };
  const db = createFakePaymentDb();
  if (options.withInvoiceDoc !== false) db.docs.set(INVOICE_DOC, { ...INVOICE_DOC_DATA });
  const handle = createWebhookHandler({
    endpointSecret: FAKE_SECRET,
    store: createMemoryEventStore(),
    handlers: createFlagHandlers({
      erased: false,
      stripe,
      flags: createFirestorePaymentFlagStore(db),
      invoiceFlags: createFirestorePaymentFlagStore(db, { collection: 'stripeInvoices' }),
      ...(options.erased === true ? { erased: erasedStore } : {}),
      now: () => NOW_MS,
    }),
    now: () => NOW_MS,
  });
  const send = (id: string, type: string, object: Record<string, unknown>) => {
    const body = eventBody({ id, type, data: { object } });
    return handle({
      method: 'POST',
      headers: { 'stripe-signature': header(FAKE_SECRET, NOW_S, body) },
      rawBody: body,
    });
  };
  return { db, send, calls };
}

describe('refunds and disputes on a subscription invoice', () => {
  it('records a refund on the invoice document of the right user', async () => {
    const { send, db, calls } = setup();
    const r = await send('evt_test_r1', 'charge.refunded', { id: 'ch_test_0001' });
    expect(r).toEqual({ status: 200, body: { received: true, outcome: 'applied' } });
    expect(calls).toEqual(['invoice-for:pi_test_0001']);
    expect(db.docs.get(INVOICE_DOC)).toEqual({
      ...INVOICE_DOC_DATA,
      refunded: true,
      amountRefunded: 500,
      fullyRefunded: false,
      refundObservedAt: NOW_MS,
      refundRevision: expect.any(String) as unknown,
    });
  });

  it('records a dispute with its status on the invoice document', async () => {
    const { send, db } = setup();
    const r = await send('evt_test_d1', 'charge.dispute.created', { id: 'dp_test_0001' });
    expect(r.body).toMatchObject({ outcome: 'applied' });
    expect(db.docs.get(INVOICE_DOC)).toMatchObject({
      disputed: true,
      disputeStatus: 'needs_response',
      firebaseUid: 'user_test_1',
    });
  });

  it('is skipped as no_user_id when the invoice has no user id, and nothing is written', async () => {
    const { send, db } = setup({ invoiceAnswer: invoice({ subscription_metadata: {} }) });
    const r = await send('evt_test_r1', 'charge.refunded', { id: 'ch_test_0001' });
    expect(r.body).toMatchObject({ outcome: 'skipped' });
    expect(db.docs.get(INVOICE_DOC)).toEqual(INVOICE_DOC_DATA);
  });

  it('is skipped as no_user_id when no invoice is found for the payment', async () => {
    const { send, db } = setup({ invoiceAnswer: null });
    const r = await send('evt_test_r1', 'charge.refunded', { id: 'ch_test_0001' });
    expect(r.body).toMatchObject({ outcome: 'skipped' });
    expect(db.docs.get(INVOICE_DOC)).toEqual(INVOICE_DOC_DATA);
  });

  it('is skipped for an erased user and writes nothing', async () => {
    const { send, db } = setup({ erased: true });
    const r = await send('evt_test_r1', 'charge.refunded', { id: 'ch_test_0001' });
    expect(r.body).toMatchObject({ outcome: 'skipped' });
    expect(db.docs.get(INVOICE_DOC)).toEqual(INVOICE_DOC_DATA);
  });

  it('refuses a live-mode invoice', async () => {
    const { send, db } = setup({ invoiceAnswer: invoice({ livemode: true }) });
    const r = await send('evt_test_r1', 'charge.refunded', { id: 'ch_test_0001' });
    expect(r.body).toMatchObject({ outcome: 'skipped' });
    expect(db.docs.get(INVOICE_DOC)).toEqual(INVOICE_DOC_DATA);
  });

  it('answers 500 (so Stripe delivers again) while a recent invoice has no document yet, and writes nothing', async () => {
    const { send, db } = setup({
      withInvoiceDoc: false,
      invoiceAnswer: invoice({ created: NOW_S - 6 * 24 * 3600 }),
      intentCreated: NOW_S - 6 * 24 * 3600,
    });
    const r = await send('evt_test_r1', 'charge.refunded', { id: 'ch_test_0001' });
    expect(r.status).toBe(500);
    expect(db.docs.has(INVOICE_DOC)).toBe(false);
  });

  it('skips a refund and a dispute on an invoice that is a week old and still has no document, with a fixed code and no retry', async () => {
    const { send, db } = setup({
      withInvoiceDoc: false,
      invoiceAnswer: invoice({ created: NOW_S - 8 * 24 * 3600 }),
      intentCreated: NOW_S - 8 * 24 * 3600,
    });
    const refund = await send('evt_test_r1', 'charge.refunded', { id: 'ch_test_0001' });
    expect(refund).toEqual({ status: 200, body: { received: true, outcome: 'skipped' } });
    const disputed = await send('evt_test_d1', 'charge.dispute.created', { id: 'dp_test_0001' });
    expect(disputed).toEqual({ status: 200, body: { received: true, outcome: 'skipped' } });
    expect(db.docs.has(INVOICE_DOC)).toBe(false);
  });

  it('counts the week from the payment, not from the invoice: an old invoice paid just now still waits for its document', async () => {
    const { send, db } = setup({
      withInvoiceDoc: false,
      invoiceAnswer: invoice({ created: NOW_S - 40 * 24 * 3600 }),
      intentCreated: NOW_S - 3600,
    });
    const refund = await send('evt_test_r1', 'charge.refunded', { id: 'ch_test_0001' });
    expect(refund.status).toBe(500);
    const disputed = await send('evt_test_d1', 'charge.dispute.created', { id: 'dp_test_0001' });
    expect(disputed.status).toBe(500);
    expect(db.docs.has(INVOICE_DOC)).toBe(false);
  });

  it('counts the week from the charge, not from the payment intent: a payment made a day ago still waits for its invoice document', async () => {
    // the invoice was finalised ten days before the payment, which was made yesterday; the refund comes now
    const { send, db } = setup({
      withInvoiceDoc: false,
      invoiceAnswer: invoice({ created: NOW_S - 12 * 24 * 3600 }),
      intentCreated: NOW_S - 10 * 24 * 3600,
      chargeCreated: NOW_S - 24 * 3600,
    });
    expect((await send('evt_test_r1', 'charge.refunded', { id: 'ch_test_0001' })).status).toBe(500);
    expect(db.docs.has(INVOICE_DOC)).toBe(false);
    db.docs.set(INVOICE_DOC, { ...INVOICE_DOC_DATA });
    const again = await send('evt_test_r1', 'charge.refunded', { id: 'ch_test_0001' });
    expect(again).toEqual({ status: 200, body: { received: true, outcome: 'applied' } });
    expect(db.docs.get(INVOICE_DOC)).toMatchObject({ refunded: true, amountRefunded: 500 });
  });

  it('skips a payment whose charge is a week old, even when its intent was made just now and there is no invoice document', async () => {
    const { send } = setup({
      withInvoiceDoc: false,
      invoiceAnswer: invoice({ created: NOW_S - 9 * 24 * 3600 }),
      intentCreated: NOW_S - 3600,
      chargeCreated: NOW_S - 8 * 24 * 3600,
    });
    const r = await send('evt_test_r1', 'charge.refunded', { id: 'ch_test_0001' });
    expect(r).toEqual({ status: 200, body: { received: true, outcome: 'skipped' } });
  });

  it('flags the invoice document once it is written, after an event that waited', async () => {
    const { send, db } = setup({
      withInvoiceDoc: false,
      invoiceAnswer: invoice({ created: NOW_S - 40 * 24 * 3600 }),
      intentCreated: NOW_S - 3600,
    });
    expect((await send('evt_test_r1', 'charge.refunded', { id: 'ch_test_0001' })).status).toBe(500);
    db.docs.set(INVOICE_DOC, { ...INVOICE_DOC_DATA });
    const again = await send('evt_test_r1', 'charge.refunded', { id: 'ch_test_0001' });
    expect(again.status).toBe(200);
    expect(db.docs.get(INVOICE_DOC)).toMatchObject({ refunded: true, amountRefunded: 500 });
  });

  it('skips once the payment itself is a week old, even when the invoice is newer', async () => {
    const { send } = setup({
      withInvoiceDoc: false,
      invoiceAnswer: invoice({ created: NOW_S - 3600 }),
      intentCreated: NOW_S - 8 * 24 * 3600,
    });
    const r = await send('evt_test_r1', 'charge.refunded', { id: 'ch_test_0001' });
    expect(r).toEqual({ status: 200, body: { received: true, outcome: 'skipped' } });
  });

  it('answers 500 when the invoice lookup fails', async () => {
    const { send } = setup({ invoiceAnswer: new Error('boom') });
    expect((await send('evt_test_r1', 'charge.refunded', { id: 'ch_test_0001' })).status).toBe(500);
  });

  it("keeps today's answer (skipped as no_user_id) when the invoice lookup is not wired in", async () => {
    const { send, db } = setup({ withLookup: false });
    const r = await send('evt_test_r1', 'charge.refunded', { id: 'ch_test_0001' });
    expect(r.body).toMatchObject({ outcome: 'skipped' });
    expect(db.docs.get(INVOICE_DOC)).toEqual(INVOICE_DOC_DATA);
  });

  it('does not lower a flag when the event is delivered twice', async () => {
    const { send, db } = setup();
    await send('evt_test_r1', 'charge.refunded', { id: 'ch_test_0001' });
    await send('evt_test_r2', 'charge.refunded', { id: 'ch_test_0001' });
    expect(db.docs.get(INVOICE_DOC)).toMatchObject({ refunded: true, amountRefunded: 500 });
  });
});
