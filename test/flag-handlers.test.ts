import { describe, expect, it } from 'vitest';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { createWebhookHandler, type LogEntry } from '../src/webhook/handler.js';
import { createFlagHandlers } from '../src/payments/flag-handlers.js';
import { createFirestorePaymentFlagStore } from '../src/payments/firestore-payment-flags.js';
import type {
  ChargeObject,
  DisputeObject,
  FlagStripeClient,
  PaymentIntentObject,
} from '../src/payments/types.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';
import { FAKE_SECRET, eventBody, header } from './support/sign.js';

const NOW_MS = Date.parse('2026-11-19T12:00:00Z');
const NOW_S = Math.floor(NOW_MS / 1000);
const DOC = 'stripePayments/pi_test_0001';
const PAYMENT = { status: 'succeeded', amount: 1900, currency: 'gbp', firebaseUid: 'user_test_1' };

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
const dispute = (o: Partial<DisputeObject> = {}): DisputeObject => ({
  id: 'dp_test_0001',
  charge: 'ch_test_0001',
  created: NOW_S - 3600,
  payment_intent: 'pi_test_0001',
  livemode: false,
  ...o,
});
const intent = (o: Partial<PaymentIntentObject> = {}): PaymentIntentObject => ({
  id: 'pi_test_0001',
  status: 'succeeded',
  amount: 1900,
  currency: 'gbp',
  livemode: false,
  created: NOW_S - 3600,
  customer: null,
  metadata: { firebaseUid: 'user_test_1' },
  ...o,
});

function setup(
  answers: {
    charges?: Record<string, ChargeObject | Error>;
    disputes?: Record<string, DisputeObject | Error>;
    intents?: Record<string, PaymentIntentObject | Error>;
  } = {},
  withDoc = true,
) {
  const calls: string[] = [];
  const pick = <T>(
    table: Record<string, T | Error> | undefined,
    id: string,
    label: string,
  ): Promise<T> => {
    calls.push(`${label}:${id}`);
    const answer = table?.[id];
    if (answer === undefined) return Promise.reject(new Error('not found'));
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  };
  const stripe: FlagStripeClient = {
    charges: {
      retrieve: (id) => pick(answers.charges ?? { ch_test_0001: charge() }, id, 'charge'),
    },
    disputes: {
      retrieve: (id) => pick(answers.disputes ?? { dp_test_0001: dispute() }, id, 'dispute'),
    },
    paymentIntents: {
      retrieve: (id) => pick(answers.intents ?? { pi_test_0001: intent() }, id, 'intent'),
    },
  };
  const db = createFakePaymentDb();
  if (withDoc) db.docs.set(DOC, { ...PAYMENT });
  const logs: LogEntry[] = [];
  const events = createMemoryEventStore();
  const handle = createWebhookHandler({
    endpointSecret: FAKE_SECRET,
    store: events,
    handlers: createFlagHandlers({
      erased: false,
      stripe,
      flags: createFirestorePaymentFlagStore(db),
      now: () => NOW_MS,
    }),
    now: () => NOW_MS,
    log: (e) => logs.push(e),
  });
  const send = (id: string, type: string, object: Record<string, unknown>) => {
    const body = eventBody({ id, type, data: { object } });
    return handle({
      method: 'POST',
      headers: { 'stripe-signature': header(FAKE_SECRET, NOW_S, body) },
      rawBody: body,
    });
  };
  return { db, logs, events, send, calls };
}

describe('charge.refunded', () => {
  it('fetches the charge again and flags the payment as refunded, from the fetched amounts and not the event body', async () => {
    const { send, db, calls } = setup();
    const r = await send('evt_test_r1', 'charge.refunded', {
      id: 'ch_test_0001',
      amount_refunded: 99999,
      refunded: true,
    });
    expect(r).toEqual({ status: 200, body: { received: true, outcome: 'applied' } });
    expect(calls).toEqual(['charge:ch_test_0001', 'charge:ch_test_0001']);
    expect(db.docs.get(DOC)).toEqual({
      ...PAYMENT,
      refunded: true,
      amountRefunded: 500,
      fullyRefunded: false,
      refundObservedAt: NOW_MS,
      refundRevision: expect.any(String) as unknown,
    });
  });

  it('flags a full refund', async () => {
    const { send, db } = setup({
      charges: { ch_test_0001: charge({ amount_refunded: 1900, refunded: true }) },
    });
    await send('evt_test_r1', 'charge.refunded', { id: 'ch_test_0001' });
    expect(db.docs.get(DOC)).toMatchObject({
      refunded: true,
      amountRefunded: 1900,
      fullyRefunded: true,
    });
  });

  it('does not touch the payment again for a duplicate delivery', async () => {
    const { send, db, calls } = setup();
    await send('evt_test_r1', 'charge.refunded', { id: 'ch_test_0001' });
    expect((await send('evt_test_r1', 'charge.refunded', { id: 'ch_test_0001' })).body).toEqual({
      received: true,
      duplicate: true,
    });
    expect(calls).toHaveLength(2); // to learn the payment, then to write
    expect(db.transactions).toBe(2);
  });

  it('skips a charge with no payment, a live-mode object, a mismatch and a bad id, writing nothing', async () => {
    const { send, db, logs } = setup({
      charges: {
        ch_test_0001: charge({ payment_intent: null }),
        ch_test_0002: charge({ id: 'ch_test_0002', livemode: true }),
        ch_test_0003: charge({ id: 'ch_test_other' }),
      },
    });
    await send('evt_test_a', 'charge.refunded', { id: 'ch_test_0001' });
    expect(logs.at(-1)).toMatchObject({ reason: 'no_payment_id' });
    await send('evt_test_b', 'charge.refunded', { id: 'ch_test_0002' });
    expect(logs.at(-1)).toMatchObject({ reason: 'live_object' });
    await send('evt_test_c', 'charge.refunded', { id: 'ch_test_0003' });
    expect(logs.at(-1)).toMatchObject({ reason: 'object_mismatch' });
    await send('evt_test_d', 'charge.refunded', { id: 'in_test_1' });
    expect(logs.at(-1)).toMatchObject({ reason: 'no_charge_id' });
    expect(db.docs.get(DOC)).toEqual(PAYMENT);
  });

  it('answers 500 and records nothing while the payment has no document yet, so the retry flags it once the payment is written', async () => {
    const { send, db, events, logs } = setup({}, false);
    expect((await send('evt_test_r1', 'charge.refunded', { id: 'ch_test_0001' })).status).toBe(500);
    // the handler says it waits, so a queued worker can tell this from a fault
    expect(logs.at(-1)).toMatchObject({ code: 'processing_failed', errorClass: 'EventWaitError' });
    expect(events.size()).toBe(0);
    db.docs.set(DOC, { ...PAYMENT });
    expect((await send('evt_test_r1', 'charge.refunded', { id: 'ch_test_0001' })).status).toBe(200);
    expect(db.docs.get(DOC)).toMatchObject({ refunded: true });
  });

  it('skips a refund, without a retry, when the payment is old and still has no document', async () => {
    const old = intent({ created: NOW_S - 8 * 24 * 3600 });
    const paid = charge({ created: NOW_S - 8 * 24 * 3600 });
    const { send, events, logs } = setup(
      { intents: { pi_test_0001: old }, charges: { ch_test_0001: paid } },
      false,
    );
    expect((await send('evt_test_r1', 'charge.refunded', { id: 'ch_test_0001' })).body).toEqual({
      received: true,
      outcome: 'skipped',
    });
    expect(events.get('evt_test_r1')?.outcome).toBe('skipped');
    expect(logs.at(-1)).toMatchObject({ reason: 'payment_not_recorded' });
  });

  it('skips a dispute, without a retry, when the payment is old and still has no document', async () => {
    const old = intent({ created: NOW_S - 8 * 24 * 3600 });
    const opened = dispute({ created: NOW_S - 8 * 24 * 3600 });
    const { send, events, logs } = setup(
      {
        intents: { pi_test_0001: old },
        charges: { ch_test_0001: charge({ created: NOW_S - 8 * 24 * 3600 }) },
        disputes: { dp_test_0001: opened },
      },
      false,
    );
    expect(
      (await send('evt_test_d1', 'charge.dispute.created', { id: 'dp_test_0001' })).status,
    ).toBe(200);
    expect(events.get('evt_test_d1')?.outcome).toBe('skipped');
    expect(logs.at(-1)).toMatchObject({ reason: 'payment_not_recorded' });
  });

  it('still answers 500 when the payment is just under a week old and has no document', async () => {
    const recent = intent({ created: NOW_S - 6 * 24 * 3600 });
    const { send, events } = setup({ intents: { pi_test_0001: recent } }, false);
    expect((await send('evt_test_r1', 'charge.refunded', { id: 'ch_test_0001' })).status).toBe(500);
    expect(events.size()).toBe(0);
  });

  it('skips, without a retry, when the payment has no document because it has no user id', async () => {
    const { send, events, logs } = setup(
      { intents: { pi_test_0001: intent({ metadata: {} }) } },
      false,
    );
    expect((await send('evt_test_r1', 'charge.refunded', { id: 'ch_test_0001' })).body).toEqual({
      received: true,
      outcome: 'skipped',
    });
    expect(events.get('evt_test_r1')?.outcome).toBe('skipped');
    expect(logs.at(-1)).toMatchObject({ reason: 'no_user_id' });
  });

  it('answers 500 and records nothing when a fetch or the write fails', async () => {
    const down = setup({ charges: { ch_test_0001: new Error('stripe down') } });
    expect((await down.send('evt_test_f1', 'charge.refunded', { id: 'ch_test_0001' })).status).toBe(
      500,
    );
    const store = setup();
    store.db.failNextCommit = new Error('store down');
    expect(
      (await store.send('evt_test_f2', 'charge.refunded', { id: 'ch_test_0001' })).status,
    ).toBe(500);
    expect(store.events.size()).toBe(0);
    expect(store.db.docs.get(DOC)).toEqual(PAYMENT);
  });
});

describe('charge.dispute.created', () => {
  it('fetches the dispute again and flags the payment as disputed', async () => {
    const { send, db, calls } = setup();
    const r = await send('evt_test_d1', 'charge.dispute.created', { id: 'dp_test_0001' });
    expect(r.body).toEqual({ received: true, outcome: 'applied' });
    expect(calls).toEqual(['dispute:dp_test_0001', 'charge:ch_test_0001', 'dispute:dp_test_0001']);
    expect(db.docs.get(DOC)).toEqual({ ...PAYMENT, disputed: true });
  });

  it('finds the payment through the charge when the dispute has no payment id', async () => {
    const { send, db, calls } = setup({
      disputes: { dp_test_0001: dispute({ payment_intent: null }) },
    });
    await send('evt_test_d1', 'charge.dispute.created', { id: 'dp_test_0001' });
    expect(calls).toEqual(['dispute:dp_test_0001', 'charge:ch_test_0001', 'dispute:dp_test_0001']);
    expect(db.docs.get(DOC)).toMatchObject({ disputed: true });
  });

  it('skips when neither the dispute nor its charge names a payment, on a live-mode or mismatched dispute, or a bad id', async () => {
    const { send, db, logs } = setup({
      disputes: {
        dp_test_0001: dispute({ payment_intent: null }),
        dp_test_0002: dispute({ id: 'dp_test_0002', livemode: true }),
        dp_test_0003: dispute({ id: 'dp_other' }),
      },
      charges: { ch_test_0001: charge({ payment_intent: null }) },
    });
    await send('evt_test_a', 'charge.dispute.created', { id: 'dp_test_0001' });
    expect(logs.at(-1)).toMatchObject({ reason: 'no_payment_id' });
    await send('evt_test_b', 'charge.dispute.created', { id: 'dp_test_0002' });
    expect(logs.at(-1)).toMatchObject({ reason: 'live_object' });
    await send('evt_test_c', 'charge.dispute.created', { id: 'dp_test_0003' });
    expect(logs.at(-1)).toMatchObject({ reason: 'object_mismatch' });
    await send('evt_test_d', 'charge.dispute.created', {});
    expect(logs.at(-1)).toMatchObject({ reason: 'no_dispute_id' });
    expect(db.docs.get(DOC)).toEqual(PAYMENT);
  });

  it('keeps no reason, amount, evidence or event body on the document', async () => {
    const { send, db } = setup({
      disputes: {
        dp_test_0001: { ...dispute(), reason: 'fraudulent', amount: 1900 } as DisputeObject,
      },
    });
    await send('evt_test_d1', 'charge.dispute.created', {
      id: 'dp_test_0001',
      reason: 'fraudulent',
    });
    expect(Object.keys(db.docs.get(DOC) ?? {}).sort()).toEqual([
      'amount',
      'currency',
      'disputed',
      'firebaseUid',
      'status',
    ]);
  });
});

describe('createFlagHandlers', () => {
  it('registers exactly the four event types it handles and refuses an unusable client or store', () => {
    const base = setup();
    const stripe = {
      charges: { retrieve: () => Promise.reject(new Error('x')) },
      disputes: { retrieve: () => Promise.reject(new Error('x')) },
      paymentIntents: { retrieve: () => Promise.reject(new Error('x')) },
    };
    const flags = createFirestorePaymentFlagStore(base.db);
    expect(Object.keys(createFlagHandlers({ erased: false, stripe, flags })).sort()).toEqual([
      'charge.dispute.closed',
      'charge.dispute.created',
      'charge.dispute.updated',
      'charge.refunded',
    ]);
    expect(() => createFlagHandlers({ erased: false, stripe: {} as never, flags })).toThrow(
      TypeError,
    );
    expect(() => createFlagHandlers({ erased: false, stripe, flags: {} as never })).toThrow(
      TypeError,
    );
  });
});
