import { describe, expect, it } from 'vitest';
import { composeHandlers } from '../src/webhook/compose.js';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { createWebhookHandler, type LogEntry } from '../src/webhook/handler.js';
import { createFlagHandlers } from '../src/payments/flag-handlers.js';
import { createPaymentHandlers } from '../src/payments/handlers.js';
import { createFirestorePaymentFlagStore } from '../src/payments/firestore-payment-flags.js';
import { createFirestorePaymentStore } from '../src/payments/firestore-payment-store.js';
import type { ChargeObject, DisputeObject, PaymentIntentObject } from '../src/payments/types.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';
import { FAKE_SECRET, eventBody, header } from './support/sign.js';

const NOW_MS = Date.parse('2026-11-19T12:00:00Z');
const NOW_S = Math.floor(NOW_MS / 1000);
const DOC = 'stripePayments/pi_test_0001';

// A payment made 8 days ago by a known user.
const intent: PaymentIntentObject = {
  id: 'pi_test_0001',
  status: 'succeeded',
  amount: 1900,
  currency: 'gbp',
  livemode: false,
  created: NOW_S - 8 * 24 * 3600,
  customer: null,
  metadata: { firebaseUid: 'user_test_1' },
};
const charge: ChargeObject = {
  id: 'ch_test_0001',
  payment_intent: 'pi_test_0001',
  created: NOW_S - 8 * 24 * 3600,
  amount: 1900,
  amount_refunded: 500,
  refunded: false,
  livemode: false,
};
const dispute: DisputeObject = {
  id: 'dp_test_0001',
  charge: 'ch_test_0001',
  created: NOW_S - 8 * 24 * 3600,
  payment_intent: 'pi_test_0001',
  livemode: false,
  status: 'needs_response',
};

function setup(withPayments: boolean) {
  const db = createFakePaymentDb();
  const logs: LogEntry[] = [];
  const stripe = {
    charges: { retrieve: () => Promise.resolve(charge) },
    disputes: { retrieve: () => Promise.resolve(dispute) },
    paymentIntents: { retrieve: () => Promise.resolve(intent) },
  };
  const payments = createFirestorePaymentStore(db);
  const handle = createWebhookHandler({
    endpointSecret: FAKE_SECRET,
    store: createMemoryEventStore(),
    handlers: composeHandlers(
      createPaymentHandlers({ erased: false, stripe, payments, now: () => NOW_MS }),
      createFlagHandlers({
        erased: false,
        stripe,
        flags: createFirestorePaymentFlagStore(db),
        ...(withPayments ? { payments } : {}),
        now: () => NOW_MS,
      }),
    ),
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
  return { db, logs, send };
}

describe('a refund or dispute that arrives before the payment document is written, a week after the payment', () => {
  it('sets the refund flag, and a later payment event keeps it', async () => {
    const { db, send } = setup(true);
    const refund = await send('evt_test_r1', 'charge.refunded', { id: 'ch_test_0001' });
    expect(refund).toEqual({ status: 200, body: { received: true, outcome: 'applied' } });
    expect(db.docs.get(DOC)).toMatchObject({
      status: 'succeeded',
      amount: 1900,
      firebaseUid: 'user_test_1',
      refunded: true,
      amountRefunded: 500,
    });
    // the payment event now arrives (a backfill, for example) and the refund event is a duplicate
    await send('evt_test_p1', 'payment_intent.succeeded', { id: 'pi_test_0001' });
    await send('evt_test_r1', 'charge.refunded', { id: 'ch_test_0001' });
    expect(db.docs.get(DOC)).toMatchObject({
      status: 'succeeded',
      refunded: true,
      amountRefunded: 500,
    });
  });

  it('sets the dispute flag in the same way', async () => {
    const { db, send } = setup(true);
    const r = await send('evt_test_d1', 'charge.dispute.created', { id: 'dp_test_0001' });
    expect(r.body).toEqual({ received: true, outcome: 'applied' });
    await send('evt_test_p1', 'payment_intent.succeeded', { id: 'pi_test_0001' });
    expect(db.docs.get(DOC)).toMatchObject({
      status: 'succeeded',
      firebaseUid: 'user_test_1',
      disputed: true,
      disputeStatus: 'needs_response',
    });
  });

  it('is skipped as payment_not_recorded, and writes no document, when no payment store is given', async () => {
    const { db, send, logs } = setup(false);
    const r = await send('evt_test_r1', 'charge.refunded', { id: 'ch_test_0001' });
    expect(r.body).toEqual({ received: true, outcome: 'skipped' });
    expect(logs.at(-1)).toMatchObject({ reason: 'payment_not_recorded' });
    expect(db.docs.has(DOC)).toBe(false);
  });
});
