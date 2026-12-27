import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { composeHandlers } from '../src/webhook/compose.js';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { createWebhookHandler } from '../src/webhook/handler.js';
import { createFlagHandlers } from '../src/payments/flag-handlers.js';
import { createPaymentHandlers } from '../src/payments/handlers.js';
import { createFirestorePaymentFlagStore } from '../src/payments/firestore-payment-flags.js';
import { createFirestorePaymentStore } from '../src/payments/firestore-payment-store.js';
import type { ChargeObject, PaymentIntentObject } from '../src/payments/types.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';
import { FAKE_SECRET, eventBody, header } from './support/sign.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const page = readFileSync(resolve(root, 'docs/operations.md'), 'utf8');
const start = page.indexOf('**A flag that waits for its payment document.**');
const text = page.slice(start, page.indexOf('\n\n', start)).replace(/\s+/g, ' ');

const DAY = 24 * 3600;
const NOW_MS = Date.parse('2026-12-20T12:00:00Z');
const NOW_S = Math.floor(NOW_MS / 1000);
const DOC = 'stripePayments/pi_test_0001';
// a payment made three days and an hour ago: the last live-mode retry is spent, the week is not over
const intent: PaymentIntentObject = {
  id: 'pi_test_0001',
  status: 'succeeded',
  amount: 1900,
  currency: 'gbp',
  livemode: false,
  created: NOW_S - 3 * DAY - 3600,
  customer: null,
  metadata: { firebaseUid: 'user_test_1' },
};
const charge: ChargeObject = {
  id: 'ch_test_0001',
  payment_intent: 'pi_test_0001',
  created: NOW_S - 3 * DAY - 3600,
  amount: 1900,
  amount_refunded: 500,
  refunded: false,
  livemode: false,
};

function setup() {
  const db = createFakePaymentDb();
  const stripe = {
    charges: { retrieve: () => Promise.resolve(charge) },
    disputes: { retrieve: () => Promise.reject(new Error('not used')) },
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
        payments,
        now: () => NOW_MS,
      }),
    ),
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
  return { db, send };
}

describe('a refund event whose payment document does not arrive within Stripe retries', () => {
  it('answers 500 on every try and records nothing, as long as the document is missing', async () => {
    const { db, send } = setup();
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const r = await send('evt_test_r1', 'charge.refunded', { id: 'ch_test_0001' });
      expect(r.status).toBe(500);
    }
    expect(db.docs.has(DOC)).toBe(false);
  });

  it('sets the flag when the same event runs again after the document exists, as a backfill does', async () => {
    const { db, send } = setup();
    expect((await send('evt_test_r1', 'charge.refunded', { id: 'ch_test_0001' })).status).toBe(500);
    await send('evt_test_p1', 'payment_intent.succeeded', { id: 'pi_test_0001' });
    const again = await send('evt_test_r1', 'charge.refunded', { id: 'ch_test_0001' });
    expect(again).toEqual({ status: 200, body: { received: true, outcome: 'applied' } });
    expect(db.docs.get(DOC)).toMatchObject({
      status: 'succeeded',
      refunded: true,
      amountRefunded: 500,
    });
  });
});

describe('the operations page on a flag that waits for its payment document', () => {
  it('says that the flag is not set when the document is still missing after the last retry', () => {
    expect(start).toBeGreaterThan(0);
    expect(text).toContain('up to three days in live mode');
    expect(text).toContain('the kit waits up to a week from the charge');
    expect(text).toContain('the plain endpoint has recorded nothing and the flag is not set');
  });

  it('says what to do: a backfill after the document exists, or a script after 30 days', () => {
    expect(text).toContain('lists that event as undelivered for 30 days');
    expect(text).toContain('run `createBackfill`');
    expect(text).toContain('older than 30 days cannot be listed');
  });

  it('says what the queued endpoint does', () => {
    expect(text).toContain('keeps the record `queued`');
    expect(text).toContain('`createQueuedEventReplay`');
  });
});
