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

const intent = (over: Partial<PaymentIntentObject> = {}): PaymentIntentObject => ({
  id: 'pi_test_0001',
  status: 'canceled',
  amount: 1900,
  currency: 'gbp',
  livemode: false,
  created: 1_798_765_000,
  customer: 'cus_test_0001',
  metadata: { firebaseUid: 'user_test_1' },
  ...over,
});

function setup(first: PaymentIntentObject = intent()) {
  /** `during` runs once, while the next fetch is on its way back with what it already read. */
  const state: { answer: PaymentIntentObject; error?: Error; during?: () => Promise<unknown> } = {
    answer: first,
  };
  const calls: string[] = [];
  const client: PaymentStripeClient = {
    paymentIntents: {
      async retrieve(id) {
        calls.push(id);
        if (state.error) throw state.error;
        const seen = state.answer;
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
    handlers: createPaymentHandlers({
      erased: false,
      stripe: client,
      payments: createFirestorePaymentStore(db),
      now: () => clock.ms,
    }),
    now: () => clock.ms,
    log: (e) => logs.push(e),
  });
  const send = (
    id: string,
    type: string,
    object: Record<string, unknown> = { id: 'pi_test_0001', object: 'payment_intent' },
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

describe('payment_intent.canceled', () => {
  it('fetches the payment again and records it as canceled, not what the event body says', async () => {
    const t = setup();
    const response = await t.send('evt_test_k1', 'payment_intent.canceled', {
      id: 'pi_test_0001',
      status: 'succeeded',
      amount: 1,
    });
    expect(response.body).toEqual({ received: true, outcome: 'applied' });
    expect(t.calls).toEqual(['pi_test_0001']);
    expect(t.db.docs.get(DOC)).toEqual({
      status: 'canceled',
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

  it('replaces an earlier failed state, and clears its failure code', async () => {
    const t = setup(
      intent({ status: 'requires_payment_method', last_payment_error: { code: 'card_declined' } }),
    );
    await t.send('evt_test_f1', 'payment_intent.payment_failed');
    expect(t.db.docs.get(DOC)).toMatchObject({
      status: 'requires_payment_method',
      failureCode: 'card_declined',
    });
    t.state.answer = intent();
    t.clock.ms += 1_000;
    await t.send('evt_test_k1', 'payment_intent.canceled');
    expect(t.db.docs.get(DOC)).toMatchObject({ status: 'canceled', failureCode: null });
  });

  it('is final: a later fetch that shows an earlier state does not bring the payment back', async () => {
    const t = setup();
    await t.send('evt_test_k1', 'payment_intent.canceled');
    t.state.answer = intent({
      status: 'requires_payment_method',
      last_payment_error: { code: 'card_declined' },
    });
    t.clock.ms += 5_000;
    await t.send('evt_test_f1', 'payment_intent.payment_failed');
    expect(t.db.docs.get(DOC)).toMatchObject({ status: 'canceled', failureCode: null });
  });

  it('keeps a newer state when a fetch that began before it arrives late (out of order)', async () => {
    const t = setup(intent({ status: 'processing' }));
    t.state.during = async () => {
      t.state.answer = intent({ status: 'requires_payment_method' });
      await t.send('evt_test_f1', 'payment_intent.payment_failed');
    };
    await t.send('evt_test_k1', 'payment_intent.canceled');
    expect(t.db.docs.get(DOC)).toMatchObject({ status: 'requires_payment_method' });
    expect(t.calls).toHaveLength(3);
  });

  it('is repeat-safe: a repeat delivery fetches and writes nothing more', async () => {
    const t = setup();
    await t.send('evt_test_k1', 'payment_intent.canceled');
    expect((await t.send('evt_test_k1', 'payment_intent.canceled')).body).toEqual({
      received: true,
      duplicate: true,
    });
    expect(t.calls).toHaveLength(1);
    expect(t.db.transactions).toBe(2); // the revision and the write, once
  });

  it('skips a payment that is live, has no user id, is not the one named, or has no usable id, writing nothing', async () => {
    const cases: [Partial<PaymentIntentObject>, string, Record<string, unknown> | undefined][] = [
      [{ livemode: true }, 'live_object', undefined],
      [{ metadata: {} }, 'no_user_id', undefined],
      [{ id: 'pi_other' }, 'object_mismatch', undefined],
      [{}, 'no_payment_id', { id: 'x' }],
    ];
    for (const [over, reason, object] of cases) {
      const t = setup(intent(over));
      await t.send('evt_test_k1', 'payment_intent.canceled', object);
      expect(t.db.docs.size, reason).toBe(0);
      expect(t.logs.at(-1), reason).toMatchObject({ code: 'skipped', reason });
    }
  });

  it('answers 500 and records nothing when Stripe fails, and the retry works', async () => {
    const t = setup();
    t.state.error = new Error('stripe down');
    expect((await t.send('evt_test_k1', 'payment_intent.canceled')).status).toBe(500);
    expect(t.db.docs.size).toBe(0);
    delete t.state.error;
    expect((await t.send('evt_test_k1', 'payment_intent.canceled')).status).toBe(200);
    expect(t.db.docs.get(DOC)).toMatchObject({ status: 'canceled' });
  });

  it('is registered next to the other payment events', () => {
    const noop = (): never => {
      throw new Error('x');
    };
    const handlers = createPaymentHandlers({
      erased: false,
      stripe: { paymentIntents: { retrieve: noop } },
      payments: { revision: () => Promise.resolve('absent'), apply: noop },
    });
    expect(Object.keys(handlers)).toContain('payment_intent.canceled');
  });
});

describe('payment_intent.processing', () => {
  it('records a payment that is still processing, from a fresh fetch', async () => {
    const { db, calls, send } = setup(intent({ status: 'processing' }));
    await send('evt_processing', 'payment_intent.processing');
    expect(calls).toEqual(['pi_test_0001']);
    expect(db.docs.get(DOC)).toMatchObject({ status: 'processing', failureCode: null });
  });
});
