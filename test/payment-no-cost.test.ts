import { describe, expect, it } from 'vitest';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { createWebhookHandler, type LogEntry } from '../src/webhook/handler.js';
import { createPaymentHandlers } from '../src/payments/handlers.js';
import { createFirestorePaymentStore } from '../src/payments/firestore-payment-store.js';
import type { NoCostSessionObject, PaymentStripeClient } from '../src/payments/types.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';
import { FAKE_SECRET, eventBody, header } from './support/sign.js';

const NOW_MS = Date.parse('2026-12-21T12:00:00Z');
const NOW_S = Math.floor(NOW_MS / 1000);
const DOC = 'stripePayments/cs_test_0001';

function session(overrides: Partial<NoCostSessionObject> = {}): NoCostSessionObject {
  return {
    id: 'cs_test_0001',
    status: 'complete',
    // What Stripe test mode answered on 21 Dec 2026 for a completed session with a 100% coupon.
    payment_status: 'paid',
    payment_intent: null,
    amount_total: 0,
    currency: 'gbp',
    livemode: false,
    created: 1_798_765_000,
    customer: 'cus_test_0001',
    metadata: { firebaseUid: 'user_test_1' },
    ...overrides,
  };
}

function setup(answer: NoCostSessionObject) {
  const calls: string[] = [];
  const client: PaymentStripeClient = {
    paymentIntents: { retrieve: () => Promise.reject(new Error('no payment to fetch')) },
    noCostSessions: {
      retrieve(id) {
        calls.push(id);
        return Promise.resolve(answer);
      },
    },
  };
  const db = createFakePaymentDb();
  const logs: LogEntry[] = [];
  const handle = createWebhookHandler({
    endpointSecret: FAKE_SECRET,
    store: createMemoryEventStore(),
    handlers: createPaymentHandlers({
      erased: false,
      stripe: client,
      payments: createFirestorePaymentStore(db),
      now: () => NOW_MS,
    }),
    now: () => NOW_MS,
    log: (entry) => logs.push(entry),
  });
  const completed = () => {
    // The event body claims no payment is needed; only the fetched session is trusted.
    const object = { id: 'cs_test_0001', mode: 'payment', payment_intent: null };
    const body = eventBody({ id: 'evt_1', type: 'checkout.session.completed', data: { object } });
    return handle({
      method: 'POST',
      headers: { 'stripe-signature': header(FAKE_SECRET, NOW_S, body) },
      rawBody: body,
    });
  };
  return { calls, db, logs, completed };
}

describe('a Checkout order with nothing to pay', () => {
  it('records a zero amount payment under the session id', async () => {
    const { calls, db, completed } = setup(session());
    expect((await completed()).status).toBe(200);
    expect(calls).toEqual(['cs_test_0001']);
    expect(db.docs.get(DOC)).toMatchObject({
      status: 'succeeded',
      amount: 0,
      currency: 'gbp',
      firebaseUid: 'user_test_1',
      customerId: 'cus_test_0001',
      failureCode: null,
    });
  });

  it('records one that Stripe calls no_payment_required too', async () => {
    const { db, completed } = setup(session({ payment_status: 'no_payment_required' }));
    await completed();
    expect(db.docs.get(DOC)).toMatchObject({ status: 'succeeded', amount: 0 });
  });

  it.each([
    ['a session Stripe says is unpaid', { payment_status: 'unpaid' }],
    ['a session that is not complete', { status: 'open' }],
    ['a total above zero', { amount_total: 500 }],
    ['a session that has a PaymentIntent', { payment_intent: 'pi_test_0001' }],
    ['a session with no user id', { metadata: {} }],
    ['a live session with a test client', { livemode: true }],
    ['another session', { id: 'cs_test_0002' }],
  ] as const)('writes nothing for %s', async (_, overrides) => {
    const { db, completed } = setup(session(overrides));
    await completed();
    expect(db.docs.get(DOC)).toBeUndefined();
  });
});

describe('a Checkout order with nothing to pay: the price and the quantity', () => {
  const metadata = (extra: Record<string, string>) => ({ firebaseUid: 'user_test_1', ...extra });

  it('keeps the price id and the quantity from the session metadata', async () => {
    const { db, completed } = setup(
      session({ metadata: metadata({ kitPriceId: 'price_abc123', kitQuantity: '3' }) }),
    );
    await completed();
    expect(db.docs.get(DOC)).toMatchObject({ priceId: 'price_abc123', quantity: 3 });
  });

  it('keeps the price id only when the buyer could change the quantity', async () => {
    const { db, completed } = setup(
      session({ metadata: metadata({ kitPriceId: 'price_abc123' }) }),
    );
    await completed();
    const doc = db.docs.get(DOC);
    expect(doc).toMatchObject({ priceId: 'price_abc123' });
    expect(doc).not.toHaveProperty('quantity');
  });

  it.each([
    ['a quantity of zero', { kitPriceId: 'price_abc123', kitQuantity: '0' }],
    ['a quantity with a sign', { kitPriceId: 'price_abc123', kitQuantity: '-2' }],
    ['a quantity above the limit', { kitPriceId: 'price_abc123', kitQuantity: '10001' }],
    ['a quantity that is not a number', { kitPriceId: 'price_abc123', kitQuantity: 'many' }],
  ])('drops %s, as for a payment', async (_, extra) => {
    const { db, completed } = setup(session({ metadata: metadata(extra) }));
    await completed();
    const doc = db.docs.get(DOC);
    expect(doc).toMatchObject({ priceId: 'price_abc123' });
    expect(doc).not.toHaveProperty('quantity');
  });

  it('drops a price id of the wrong shape and keeps a valid quantity, as for a payment', async () => {
    const { db, completed } = setup(
      session({ metadata: metadata({ kitPriceId: 'prod_abc', kitQuantity: '2' }) }),
    );
    await completed();
    const doc = db.docs.get(DOC);
    expect(doc).not.toHaveProperty('priceId');
    expect(doc).toMatchObject({ quantity: 2 });
  });

  it('has neither for an order made before the kit wrote them', async () => {
    const { db, completed } = setup(session());
    await completed();
    const doc = db.docs.get(DOC);
    expect(doc).not.toHaveProperty('priceId');
    expect(doc).not.toHaveProperty('quantity');
  });
});
