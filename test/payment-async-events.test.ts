import { describe, expect, it } from 'vitest';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { createWebhookHandler, type LogEntry } from '../src/webhook/handler.js';
import { createPaymentHandlers } from '../src/payments/handlers.js';
import { createFirestorePaymentStore } from '../src/payments/firestore-payment-store.js';
import type { PaymentIntentObject, PaymentStripeClient } from '../src/payments/types.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';
import { FAKE_SECRET, eventBody, header } from './support/sign.js';

const NOW_MS = Date.parse('2026-11-20T12:00:00Z');
const NOW_S = Math.floor(NOW_MS / 1000);
const DOC = 'stripePayments/pi_test_0001';
const SUCCEEDED = 'checkout.session.async_payment_succeeded';
const FAILED = 'checkout.session.async_payment_failed';

function intent(overrides: Partial<PaymentIntentObject> = {}): PaymentIntentObject {
  return {
    id: 'pi_test_0001',
    status: 'processing',
    amount: 1900,
    currency: 'eur',
    livemode: false,
    created: 1_798_765_000,
    customer: 'cus_test_0001',
    metadata: { firebaseUid: 'user_test_1' },
    ...overrides,
  };
}

/** A fake Stripe client that answers with the payment as it is right now. It never touches the network. */
function setup(clock = { ms: NOW_MS }) {
  const current = { value: intent() };
  const calls: string[] = [];
  const stripe: PaymentStripeClient = {
    paymentIntents: {
      retrieve(id) {
        calls.push(id);
        return Promise.resolve(current.value);
      },
    },
  };
  const db = createFakePaymentDb();
  const logs: LogEntry[] = [];
  const events = createMemoryEventStore();
  const handle = createWebhookHandler({
    endpointSecret: FAKE_SECRET,
    store: events,
    handlers: createPaymentHandlers({
      erased: false,
      stripe,
      payments: createFirestorePaymentStore(db),
      now: () => clock.ms,
    }),
    now: () => clock.ms,
    log: (entry) => logs.push(entry),
  });
  const send = (id: string, type: string, object: Record<string, unknown>) => {
    const body = eventBody({ id, type, data: { object } });
    return handle({
      method: 'POST',
      headers: { 'stripe-signature': header(FAKE_SECRET, Math.floor(clock.ms / 1000), body) },
      rawBody: body,
    });
  };
  const session = (extra: Record<string, unknown> = {}) => ({
    id: 'cs_test_1',
    mode: 'payment',
    payment_status: 'unpaid',
    payment_intent: 'pi_test_0001',
    ...extra,
  });
  return { current, calls, db, logs, events, send, session, clock };
}

describe('checkout.session.async_payment_succeeded', () => {
  it('fetches the payment again and writes what Stripe says now, not what the event body says', async () => {
    const { send, db, current, session, calls } = setup();
    current.value = intent({ status: 'succeeded' });
    const response = await send('evt_test_s1', SUCCEEDED, session({ payment_status: 'unpaid' }));
    expect(response).toEqual({ status: 200, body: { received: true, outcome: 'applied' } });
    expect(calls).toEqual(['pi_test_0001']);
    expect(db.docs.get(DOC)).toMatchObject({
      status: 'succeeded',
      amount: 1900,
      currency: 'eur',
      firebaseUid: 'user_test_1',
    });
  });

  it('takes a payment from processing to succeeded when the delayed payment settles', async () => {
    const { send, db, current, session, clock } = setup();
    await send('evt_test_c1', 'checkout.session.completed', session());
    expect(db.docs.get(DOC)).toMatchObject({ status: 'processing' });
    current.value = intent({ status: 'succeeded' });
    clock.ms += 3 * 86_400_000;
    await send('evt_test_s1', SUCCEEDED, session({ payment_status: 'paid' }));
    expect(db.docs.get(DOC)).toMatchObject({ status: 'succeeded' });
  });

  it('writes nothing more for a repeat delivery and does not fetch again', async () => {
    const { send, db, current, session, calls } = setup();
    current.value = intent({ status: 'succeeded' });
    await send('evt_test_s1', SUCCEEDED, session());
    expect((await send('evt_test_s1', SUCCEEDED, session())).body).toEqual({
      received: true,
      duplicate: true,
    });
    expect(calls).toHaveLength(1);
    expect(db.transactions).toBe(2); // the revision and the write, once
  });

  it('does not let a late success event undo a refund flag or a finished payment', async () => {
    const { send, db, current, session, clock } = setup();
    current.value = intent({ status: 'succeeded' });
    await send('evt_test_s1', SUCCEEDED, session());
    db.docs.set(DOC, { ...db.docs.get(DOC), refunded: true });
    clock.ms += 1000;
    await send('evt_test_s2', SUCCEEDED, session()); // another delivery of the same news with a new event id
    expect(db.docs.get(DOC)).toMatchObject({ status: 'succeeded', refunded: true });
  });
});

describe('checkout.session.async_payment_failed', () => {
  it('writes the failed state and the short error code from the fetched payment', async () => {
    const { send, db, current, session } = setup();
    current.value = intent({
      status: 'requires_payment_method',
      last_payment_error: { code: 'payment_method_unexpected_state' },
    });
    const response = await send('evt_test_f1', FAILED, session());
    expect(response.body).toEqual({ received: true, outcome: 'applied' });
    expect(db.docs.get(DOC)).toMatchObject({
      status: 'requires_payment_method',
      failureCode: 'payment_method_unexpected_state',
    });
  });

  it('keeps a succeeded payment when a failure event arrives late (out of order)', async () => {
    const { send, db, current, session, clock } = setup();
    current.value = intent({ status: 'succeeded' });
    await send('evt_test_s1', SUCCEEDED, session());
    // a late async_payment_failed arrives; Stripe still says succeeded, and even a stale answer must not undo it
    clock.ms += 5000;
    current.value = intent({
      status: 'requires_payment_method',
      last_payment_error: { code: 'card_declined' },
    });
    await send('evt_test_f1', FAILED, session());
    expect(db.docs.get(DOC)).toMatchObject({ status: 'succeeded' });
    expect(db.docs.get(DOC)?.['failureCode']).toBeNull();
  });

  it('lets a failed attempt be followed by a later success of the same payment', async () => {
    const { send, db, current, session, clock } = setup();
    current.value = intent({
      status: 'requires_payment_method',
      last_payment_error: { code: 'card_declined' },
    });
    await send('evt_test_f1', FAILED, session());
    clock.ms += 5000;
    current.value = intent({ status: 'succeeded' });
    await send('evt_test_s1', SUCCEEDED, session());
    expect(db.docs.get(DOC)).toMatchObject({ status: 'succeeded', failureCode: null });
  });
});

describe('both asynchronous events', () => {
  it.each([SUCCEEDED, FAILED])(
    '%s skips a session that is not in payment mode, one with no payment, and a payment with no user id',
    async (type) => {
      const { send, db, logs, calls, current, session } = setup();
      await send('evt_test_a1', type, session({ mode: 'subscription', payment_intent: null }));
      expect(logs.at(-1)).toMatchObject({ code: 'skipped', reason: 'not_a_payment' });
      await send('evt_test_a2', type, session({ payment_intent: null }));
      expect(logs.at(-1)).toMatchObject({ reason: 'no_payment_id' });
      expect(calls).toEqual([]);
      current.value = intent({ metadata: {} });
      await send('evt_test_a3', type, session());
      expect(logs.at(-1)).toMatchObject({ reason: 'no_user_id' });
      expect(db.docs.size).toBe(0);
    },
  );

  it.each([SUCCEEDED, FAILED])(
    '%s skips a live-mode payment and answers 500 with nothing recorded when the fetch fails',
    async (type) => {
      const { send, db, logs, events, current, session } = setup();
      current.value = intent({ livemode: true });
      await send('evt_test_l1', type, session());
      expect(logs.at(-1)).toMatchObject({ reason: 'live_object' });
      const failing: PaymentStripeClient = {
        paymentIntents: { retrieve: () => Promise.reject(new Error('down')) },
      };
      const down = createWebhookHandler({
        endpointSecret: FAKE_SECRET,
        store: events,
        handlers: createPaymentHandlers({
          erased: false,
          stripe: failing,
          payments: createFirestorePaymentStore(db),
        }),
        now: () => NOW_MS,
      });
      const body = eventBody({ id: 'evt_test_l2', type, data: { object: session() } });
      const response = await down({
        method: 'POST',
        headers: { 'stripe-signature': header(FAKE_SECRET, NOW_S, body) },
        rawBody: body,
      });
      expect(response.status).toBe(500);
      expect(events.get('evt_test_l2')).toBeUndefined();
    },
  );

  it('are handled by the payment handlers together with the payment intent events and the session completion', () => {
    const handlers = createPaymentHandlers({
      erased: false,
      stripe: { paymentIntents: { retrieve: () => Promise.reject(new Error('x')) } },
      payments: createFirestorePaymentStore(createFakePaymentDb()),
    });
    expect(Object.keys(handlers).sort()).toEqual([
      'checkout.session.async_payment_failed',
      'checkout.session.async_payment_succeeded',
      'checkout.session.completed',
      'payment_intent.canceled',
      'payment_intent.payment_failed',
      'payment_intent.processing',
      'payment_intent.succeeded',
    ]);
  });
});
