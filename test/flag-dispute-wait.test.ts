import { describe, expect, it } from 'vitest';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { createWebhookHandler, type LogEntry } from '../src/webhook/handler.js';
import { createFlagHandlers } from '../src/payments/flag-handlers.js';
import { createFirestorePaymentFlagStore } from '../src/payments/firestore-payment-flags.js';
import { createFirestorePaymentStore } from '../src/payments/firestore-payment-store.js';
import type { ChargeObject, DisputeObject, PaymentIntentObject } from '../src/payments/types.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';
import { FAKE_SECRET, eventBody, header } from './support/sign.js';

const NOW_MS = Date.parse('2026-11-19T12:00:00Z');
const NOW_S = Math.floor(NOW_MS / 1000);
const DAY = 24 * 3600;
const DOC = 'stripePayments/pi_test_0001';

function build(options: {
  chargeAgeDays: number;
  disputeAgeDays: number;
  chargeLivemode?: boolean;
  disputePaymentIntent?: string | null;
}) {
  const intent: PaymentIntentObject = {
    id: 'pi_test_0001',
    status: 'succeeded',
    amount: 1900,
    currency: 'gbp',
    livemode: false,
    created: NOW_S - options.chargeAgeDays * DAY,
    customer: null,
    metadata: { firebaseUid: 'user_test_1' },
  };
  const charge: ChargeObject = {
    id: 'ch_test_0001',
    payment_intent: 'pi_test_0001',
    created: NOW_S - options.chargeAgeDays * DAY,
    amount: 1900,
    amount_refunded: 500,
    refunded: false,
    livemode: options.chargeLivemode ?? false,
  };
  const dispute: DisputeObject = {
    id: 'dp_test_0001',
    charge: 'ch_test_0001',
    created: NOW_S - options.disputeAgeDays * DAY,
    payment_intent:
      options.disputePaymentIntent === undefined ? 'pi_test_0001' : options.disputePaymentIntent,
    livemode: false,
    status: 'needs_response',
  };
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
    handlers: createFlagHandlers({
      erased: false,
      stripe,
      flags: createFirestorePaymentFlagStore(db),
      payments,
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
  return { db, logs, send };
}

describe('the wait of a dispute for the payment document', () => {
  it('counts the week from the charge, as a refund does: an old charge and a new dispute are written at once', async () => {
    const refund = build({ chargeAgeDays: 8, disputeAgeDays: 1 });
    const refunded = await refund.send('evt_test_r1', 'charge.refunded', { id: 'ch_test_0001' });
    expect(refunded.body).toEqual({ received: true, outcome: 'applied' });

    const { db, send } = build({ chargeAgeDays: 8, disputeAgeDays: 1 });
    const r = await send('evt_test_d1', 'charge.dispute.created', { id: 'dp_test_0001' });
    expect(r.body).toEqual({ received: true, outcome: 'applied' });
    expect(db.docs.get(DOC)).toMatchObject({ disputed: true, disputeStatus: 'needs_response' });
  });

  it('counts the same when the dispute names no payment and the charge does', async () => {
    const { db, send } = build({ chargeAgeDays: 8, disputeAgeDays: 1, disputePaymentIntent: null });
    const r = await send('evt_test_d1', 'charge.dispute.created', { id: 'dp_test_0001' });
    expect(r.body).toEqual({ received: true, outcome: 'applied' });
    expect(db.docs.get(DOC)).toMatchObject({ disputed: true });
  });

  it('still waits for a payment made less than a week ago', async () => {
    const { db, send } = build({ chargeAgeDays: 2, disputeAgeDays: 1 });
    const r = await send('evt_test_d1', 'charge.dispute.created', { id: 'dp_test_0001' });
    expect(r.status).not.toBe(200);
    expect(db.docs.has(DOC)).toBe(false);
  });

  it('refuses a dispute whose charge is in the other mode, and writes nothing', async () => {
    const { db, send } = build({ chargeAgeDays: 8, disputeAgeDays: 1, chargeLivemode: true });
    const r = await send('evt_test_d1', 'charge.dispute.created', { id: 'dp_test_0001' });
    expect(r.body).toMatchObject({ received: true, outcome: 'skipped' });
    expect(db.docs.has(DOC)).toBe(false);
  });
});
