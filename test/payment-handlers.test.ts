import { describe, expect, it } from 'vitest';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { createWebhookHandler, type LogEntry } from '../src/webhook/handler.js';
import { createPaymentHandlers } from '../src/payments/handlers.js';
import { createFirestorePaymentStore } from '../src/payments/firestore-payment-store.js';
import type { PaymentIntentObject, PaymentStripeClient } from '../src/payments/types.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';
import { FAKE_SECRET, eventBody, header } from './support/sign.js';

const NOW_MS = Date.parse('2026-11-19T12:00:00Z');
const NOW_S = Math.floor(NOW_MS / 1000);

function intent(overrides: Partial<PaymentIntentObject> = {}): PaymentIntentObject {
  return {
    id: 'pi_test_0001',
    status: 'succeeded',
    amount: 1900,
    currency: 'gbp',
    livemode: false,
    created: 1_798_765_000,
    customer: 'cus_test_0001',
    metadata: { firebaseUid: 'user_test_1' },
    ...overrides,
  };
}

/** A fake Stripe client that answers from a table and counts the calls. It never touches the network. */
function fakeStripe(answers: Record<string, PaymentIntentObject | Error>) {
  const calls: string[] = [];
  const client: PaymentStripeClient = {
    paymentIntents: {
      retrieve(id) {
        calls.push(id);
        const answer = answers[id];
        if (answer === undefined) return Promise.reject(new Error('no such payment'));
        return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
      },
    },
  };
  return { client, calls, answers };
}

function setup(answers: Record<string, PaymentIntentObject | Error>, clock = { ms: NOW_MS }) {
  const stripe = fakeStripe(answers);
  const db = createFakePaymentDb();
  const logs: LogEntry[] = [];
  const events = createMemoryEventStore();
  const handlers = createPaymentHandlers({
    erased: false,
    stripe: stripe.client,
    payments: createFirestorePaymentStore(db),
    now: () => clock.ms,
  });
  const handle = createWebhookHandler({
    endpointSecret: FAKE_SECRET,
    store: events,
    handlers,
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

const PAYMENT_DOC = 'stripePayments/pi_test_0001';

describe('payment_intent events', () => {
  it('fetches the payment again and writes its state, trusting the fetched object, not the event body', async () => {
    const { send, db, stripe } = setup({ pi_test_0001: intent() });
    const response = await send('evt_test_a1', 'payment_intent.succeeded', {
      id: 'pi_test_0001',
      status: 'requires_payment_method', // a stale or forged body: it must not reach the document
      amount: 1,
    });
    expect(response).toEqual({ status: 200, body: { received: true, outcome: 'applied' } });
    expect(stripe.calls).toEqual(['pi_test_0001']);
    expect(db.docs.get(PAYMENT_DOC)).toEqual({
      status: 'succeeded',
      amount: 1900,
      currency: 'gbp',
      firebaseUid: 'user_test_1',
      customerId: 'cus_test_0001',
      created: 1_798_765_000,
      observedAt: NOW_MS,
      failureCode: null,
      revision: expect.any(String) as unknown,
    });
  });

  it("records a failed payment with Stripe's short error code", async () => {
    const failed = intent({
      status: 'requires_payment_method',
      last_payment_error: { code: 'card_declined' },
    });
    const { send, db } = setup({ pi_test_0001: failed });
    await send('evt_test_f1', 'payment_intent.payment_failed', { id: 'pi_test_0001' });
    expect(db.docs.get(PAYMENT_DOC)).toMatchObject({
      status: 'requires_payment_method',
      failureCode: 'card_declined',
    });
  });

  it('does not write a second time for a duplicate delivery and does not fetch again', async () => {
    const { send, db, stripe } = setup({ pi_test_0001: intent() });
    await send('evt_test_a1', 'payment_intent.succeeded', { id: 'pi_test_0001' });
    const again = await send('evt_test_a1', 'payment_intent.succeeded', { id: 'pi_test_0001' });
    expect(again.body).toEqual({ received: true, duplicate: true });
    expect(stripe.calls).toHaveLength(1);
    expect(db.transactions).toBe(2); // the revision and the write, once
  });

  it('keeps the newer state when events arrive out of order', async () => {
    const { send, db, stripe, clock } = setup({
      pi_test_0001: intent({
        status: 'requires_payment_method',
        last_payment_error: { code: 'card_declined' },
      }),
    });
    await send('evt_test_f1', 'payment_intent.payment_failed', { id: 'pi_test_0001' });
    stripe.answers['pi_test_0001'] = intent();
    clock.ms += 5_000;
    await send('evt_test_a1', 'payment_intent.succeeded', { id: 'pi_test_0001' });
    // a late retry of the older failure event arrives with a new event id and fetches the current state
    clock.ms += 5_000;
    await send('evt_test_f2', 'payment_intent.payment_failed', { id: 'pi_test_0001' });
    expect(db.docs.get(PAYMENT_DOC)).toMatchObject({ status: 'succeeded' });
    expect(db.docs.get(PAYMENT_DOC)?.['failureCode']).toBeNull();
  });

  it('does not let a slow, older fetch replace a newer one', async () => {
    const clock = { ms: NOW_MS };
    const { send, db, stripe } = setup({ pi_test_0001: intent({ status: 'processing' }) }, clock);
    // the first delivery reads the old state and is held; a second delivery completes meanwhile; then the first is released
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let entered: () => void = () => undefined;
    const reached = new Promise<void>((resolve) => (entered = resolve));
    const inner = stripe.client.paymentIntents;
    const original = inner.retrieve.bind(inner);
    let calls = 0;
    stripe.client.paymentIntents.retrieve = async (id) => {
      const answer = await original(id);
      calls += 1;
      if (calls === 1) {
        entered();
        await gate;
      }
      return answer;
    };
    const one = send('evt_test_p1', 'payment_intent.succeeded', { id: 'pi_test_0001' });
    await reached;
    clock.ms += 1_000;
    stripe.answers['pi_test_0001'] = intent();
    await send('evt_test_p2', 'payment_intent.succeeded', { id: 'pi_test_0001' });
    release();
    await one;
    expect(db.docs.get(PAYMENT_DOC)?.['status']).toBe('succeeded');
  });

  it('records a payment with no user id as skipped, with a code, and writes nothing', async () => {
    const { send, db, logs, events } = setup({ pi_test_0001: intent({ metadata: {} }) });
    const response = await send('evt_test_n1', 'payment_intent.succeeded', { id: 'pi_test_0001' });
    expect(response.body).toEqual({ received: true, outcome: 'skipped' });
    expect(db.docs.size).toBe(0);
    expect(events.get('evt_test_n1')?.outcome).toBe('skipped');
    expect(logs.at(-1)).toMatchObject({ code: 'skipped', reason: 'no_user_id' });
  });

  it('skips an object that is not test mode, a body with no payment id, and a payment id of the wrong shape', async () => {
    const { send, db, logs } = setup({ pi_test_0001: intent({ livemode: true }) });
    await send('evt_test_l1', 'payment_intent.succeeded', { id: 'pi_test_0001' });
    expect(logs.at(-1)).toMatchObject({ reason: 'live_object' });
    await send('evt_test_l2', 'payment_intent.succeeded', {});
    expect(logs.at(-1)).toMatchObject({ reason: 'no_payment_id' });
    await send('evt_test_l3', 'payment_intent.succeeded', { id: 'in_test_1' });
    expect(logs.at(-1)).toMatchObject({ reason: 'no_payment_id' });
    expect(db.docs.size).toBe(0);
  });

  it('skips a fetched object that is not the payment the event named', async () => {
    const { send, db, logs } = setup({ pi_test_0001: intent({ id: 'pi_test_other' }) });
    await send('evt_test_m1', 'payment_intent.succeeded', { id: 'pi_test_0001' });
    expect(logs.at(-1)).toMatchObject({ reason: 'object_mismatch' });
    expect(db.docs.size).toBe(0);
  });

  it('answers 500 and records nothing when the fetch fails, so Stripe delivers again and the retry works', async () => {
    const { send, db, events, stripe } = setup({ pi_test_0001: new Error('stripe down') });
    const first = await send('evt_test_r1', 'payment_intent.succeeded', { id: 'pi_test_0001' });
    expect(first).toEqual({ status: 500, body: { error: 'processing_failed' } });
    expect(events.size()).toBe(0);
    stripe.answers['pi_test_0001'] = intent();
    expect(
      (await send('evt_test_r1', 'payment_intent.succeeded', { id: 'pi_test_0001' })).status,
    ).toBe(200);
    expect(db.docs.get(PAYMENT_DOC)?.['status']).toBe('succeeded');
  });

  it('answers 500 and records nothing when the write fails', async () => {
    const { send, db, events } = setup({ pi_test_0001: intent() });
    db.failNextCommit = new Error('store down');
    expect(
      (await send('evt_test_w1', 'payment_intent.succeeded', { id: 'pi_test_0001' })).status,
    ).toBe(500);
    expect(events.size()).toBe(0);
    expect(db.docs.size).toBe(0);
  });

  it('keeps no card, email, address or event body in the document', async () => {
    const { send, db } = setup({
      pi_test_0001: {
        ...intent(),
        receipt_email: 'someone@example.test',
        shipping: { name: 'A' },
      } as PaymentIntentObject,
    });
    await send('evt_test_p3', 'payment_intent.succeeded', {
      id: 'pi_test_0001',
      receipt_email: 'x@example.test',
    });
    expect(Object.keys(db.docs.get(PAYMENT_DOC) ?? {}).sort()).toEqual([
      'amount',
      'created',
      'currency',
      'customerId',
      'failureCode',
      'firebaseUid',
      'observedAt',
      'revision',
      'status',
    ]);
  });
});

describe('checkout.session.completed in payment mode', () => {
  it('fetches the payment the session names and writes it', async () => {
    const { send, db, stripe } = setup({ pi_test_0001: intent() });
    const response = await send('evt_test_c1', 'checkout.session.completed', {
      id: 'cs_test_1',
      mode: 'payment',
      payment_intent: 'pi_test_0001',
    });
    expect(response.body).toEqual({ received: true, outcome: 'applied' });
    expect(stripe.calls).toEqual(['pi_test_0001']);
    expect(db.docs.get(PAYMENT_DOC)).toMatchObject({
      status: 'succeeded',
      firebaseUid: 'user_test_1',
    });
  });

  it('skips a session in another mode without a fetch, and a payment session with no payment', async () => {
    const { send, stripe, logs, db } = setup({ pi_test_0001: intent() });
    await send('evt_test_c2', 'checkout.session.completed', {
      id: 'cs_test_2',
      mode: 'subscription',
      subscription: 'sub_test_1',
    });
    expect(logs.at(-1)).toMatchObject({ code: 'skipped', reason: 'not_a_payment' });
    await send('evt_test_c3', 'checkout.session.completed', {
      id: 'cs_test_3',
      mode: 'payment',
      payment_intent: null,
    });
    expect(logs.at(-1)).toMatchObject({ reason: 'no_payment_id' });
    expect(stripe.calls).toEqual([]);
    expect(db.docs.size).toBe(0);
  });

  it('writes the same payment once when the session and the payment events both arrive', async () => {
    const { send, db } = setup({ pi_test_0001: intent() });
    await send('evt_test_c1', 'checkout.session.completed', {
      id: 'cs_test_1',
      mode: 'payment',
      payment_intent: 'pi_test_0001',
    });
    await send('evt_test_a1', 'payment_intent.succeeded', { id: 'pi_test_0001' });
    expect(db.docs.size).toBe(1);
  });
});

describe('createPaymentHandlers', () => {
  it('registers exactly the seven event types it handles', () => {
    const handlers = createPaymentHandlers({
      erased: false,
      stripe: fakeStripe({}).client,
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

  it('refuses a stripe client or a store it cannot use', () => {
    const ok = {
      stripe: fakeStripe({}).client,
      payments: createFirestorePaymentStore(createFakePaymentDb()),
    };
    expect(() => createPaymentHandlers({ erased: false, ...ok, stripe: {} as never })).toThrow(
      TypeError,
    );
    expect(() => createPaymentHandlers({ erased: false, ...ok, payments: {} as never })).toThrow(
      TypeError,
    );
  });
});
