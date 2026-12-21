import { describe, expect, it } from 'vitest';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { composeHandlers } from '../src/webhook/compose.js';
import { createWebhookHandler, type LogEntry } from '../src/webhook/handler.js';
import { createSessionHandlers } from '../src/payments/session-handlers.js';
import { createPaymentHandlers } from '../src/payments/handlers.js';
import { createFirestorePaymentStore } from '../src/payments/firestore-payment-store.js';
import { createFirestoreSessionStore } from '../src/payments/firestore-session-store.js';
import type { SessionObject, SessionStripeClient } from '../src/payments/types.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';
import { FAKE_SECRET, eventBody, header } from './support/sign.js';

const NOW_MS = Date.parse('2026-11-20T12:00:00Z');
const DOC = 'stripeCheckoutSessions/cs_test_0001';

function session(overrides: Partial<SessionObject> = {}): SessionObject {
  return {
    id: 'cs_test_0001',
    status: 'expired',
    mode: 'payment',
    livemode: false,
    created: 1_798_765_000,
    expires_at: 1_798_851_400,
    metadata: { firebaseUid: 'user_test_1' },
    ...overrides,
  };
}

function setup(answer: SessionObject | Error = session(), clock = { ms: NOW_MS }) {
  const state: {
    answer: SessionObject | Error;
    hold: Promise<void>[];
    entered: (() => void) | undefined;
  } = { answer, hold: [], entered: undefined };
  const calls: string[] = [];
  const stripe: SessionStripeClient = {
    checkout: {
      sessions: {
        async retrieve(id) {
          calls.push(id);
          const seen = state.answer; // what Stripe says at the moment of the request
          state.entered?.();
          const hold = state.hold.shift();
          if (hold !== undefined) await hold;
          if (seen instanceof Error) throw seen;
          return seen;
        },
      },
    },
  };
  const db = createFakePaymentDb();
  const logs: LogEntry[] = [];
  const events = createMemoryEventStore();
  const handle = createWebhookHandler({
    endpointSecret: FAKE_SECRET,
    store: events,
    handlers: createSessionHandlers({
      erased: false,
      stripe,
      sessions: createFirestoreSessionStore(db),
      now: () => clock.ms,
    }),
    now: () => clock.ms,
    log: (entry) => logs.push(entry),
  });
  const send = (id: string, object: Record<string, unknown>) => {
    const body = eventBody({ id, type: 'checkout.session.expired', data: { object } });
    return handle({
      method: 'POST',
      headers: { 'stripe-signature': header(FAKE_SECRET, Math.floor(clock.ms / 1000), body) },
      rawBody: body,
    });
  };
  return { state, calls, db, logs, events, send, clock };
}

describe('checkout.session.expired', () => {
  it('fetches the session again and records it as expired, from the fetched object and not the event body', async () => {
    const { send, db, calls } = setup();
    const response = await send('evt_test_e1', {
      id: 'cs_test_0001',
      status: 'complete',
      mode: 'subscription',
    });
    expect(response).toEqual({ status: 200, body: { received: true, outcome: 'applied' } });
    expect(calls).toEqual(['cs_test_0001']);
    expect(db.docs.get(DOC)).toEqual({
      status: 'expired',
      mode: 'payment',
      firebaseUid: 'user_test_1',
      created: 1_798_765_000,
      expiresAt: 1_798_851_400,
      observedAt: NOW_MS,
      revision: expect.any(String) as unknown,
    });
  });

  it('records a subscription session that expired too', async () => {
    const { send, db } = setup(session({ mode: 'subscription' }));
    await send('evt_test_e1', { id: 'cs_test_0001' });
    expect(db.docs.get(DOC)).toMatchObject({ mode: 'subscription', status: 'expired' });
  });

  it('writes nothing more for a repeat delivery and does not fetch again', async () => {
    const { send, db, calls } = setup();
    await send('evt_test_e1', { id: 'cs_test_0001' });
    expect((await send('evt_test_e1', { id: 'cs_test_0001' })).body).toEqual({
      received: true,
      duplicate: true,
    });
    expect(calls).toHaveLength(1);
    expect(db.transactions).toBe(2); // the revision and the write, once
  });

  it('does not record a session that Stripe says is not expired, whatever the event body says', async () => {
    for (const status of ['open', 'complete', null]) {
      const { send, db, logs } = setup(session({ status }));
      await send('evt_test_n1', { id: 'cs_test_0001', status: 'expired' });
      expect(logs.at(-1)).toMatchObject({ code: 'skipped', reason: 'not_expired' });
      expect(db.docs.size).toBe(0);
    }
  });

  it('does not let a late expiry event replace a session that is recorded as complete', async () => {
    const { send, db } = setup();
    db.docs.set(DOC, {
      status: 'complete',
      mode: 'payment',
      firebaseUid: 'user_test_1',
      created: 1,
      expiresAt: 2,
      observedAt: 1,
    });
    await send('evt_test_e1', { id: 'cs_test_0001' });
    expect(db.docs.get(DOC)?.['status']).toBe('complete');
  });

  it('keeps the newer record when a slow older fetch finishes last (out of order)', async () => {
    const clock = { ms: NOW_MS };
    const { send, db, state } = setup(session({ mode: 'subscription' }), clock);
    let release: () => void = () => undefined;
    state.hold = [new Promise<void>((resolve) => (release = resolve))];
    const reached = new Promise<void>((resolve) => (state.entered = resolve));
    const first = send('evt_test_o1', { id: 'cs_test_0001' }); // reads the old answer, then waits
    await reached;
    state.entered = undefined;
    state.answer = session({ mode: 'payment' });
    clock.ms += 1000;
    await send('evt_test_o2', { id: 'cs_test_0001' }); // a later fetch finishes first
    release();
    await first;
    expect(db.docs.get(DOC)).toMatchObject({ mode: 'payment', observedAt: NOW_MS + 1000 });
  });

  it('skips a session with no user id, a live-mode session, a mismatched object and a body with no session id', async () => {
    const none = setup(session({ metadata: {} }));
    await none.send('evt_test_u1', { id: 'cs_test_0001' });
    expect(none.logs.at(-1)).toMatchObject({ reason: 'no_user_id' });
    expect(none.db.docs.size).toBe(0);
    const live = setup(session({ livemode: true }));
    await live.send('evt_test_u2', { id: 'cs_test_0001' });
    expect(live.logs.at(-1)).toMatchObject({ reason: 'live_object' });
    const other = setup(session({ id: 'cs_test_other' }));
    await other.send('evt_test_u3', { id: 'cs_test_0001' });
    expect(other.logs.at(-1)).toMatchObject({ reason: 'object_mismatch' });
    const bad = setup();
    await bad.send('evt_test_u4', {});
    expect(bad.logs.at(-1)).toMatchObject({ reason: 'no_session_id' });
    await bad.send('evt_test_u5', { id: 'pi_test_1' });
    expect(bad.logs.at(-1)).toMatchObject({ reason: 'no_session_id' });
    expect(bad.calls).toEqual([]);
  });

  it('answers 500 and records nothing when the fetch or the write fails, and the retry works', async () => {
    const { send, db, events, state } = setup(new Error('stripe down'));
    expect((await send('evt_test_r1', { id: 'cs_test_0001' })).status).toBe(500);
    expect(events.size()).toBe(0);
    state.answer = session();
    db.failNextCommit = new Error('store down');
    expect((await send('evt_test_r1', { id: 'cs_test_0001' })).status).toBe(500);
    expect(events.size()).toBe(0);
    expect((await send('evt_test_r1', { id: 'cs_test_0001' })).status).toBe(200);
    expect(db.docs.get(DOC)?.['status']).toBe('expired');
  });

  it('keeps no email, address, link or event body in the document', async () => {
    const { send, db } = setup({
      ...session(),
      customer_email: 'a@example.test',
      url: 'https://example.test/pay',
    } as SessionObject);
    await send('evt_test_p1', { id: 'cs_test_0001', customer_email: 'b@example.test' });
    expect(Object.keys(db.docs.get(DOC) ?? {}).sort()).toEqual([
      'created',
      'expiresAt',
      'firebaseUid',
      'mode',
      'observedAt',
      'revision',
      'status',
    ]);
  });
});

describe('createSessionHandlers', () => {
  it('registers exactly the one event type it handles and refuses an unusable client or store', () => {
    const ok = {
      erased: false as const,
      stripe: {
        checkout: { sessions: { retrieve: () => Promise.reject(new Error('x')) } },
      } as SessionStripeClient,
      sessions: createFirestoreSessionStore(createFakePaymentDb()),
    };
    expect(Object.keys(createSessionHandlers(ok))).toEqual(['checkout.session.expired']);
    expect(() => createSessionHandlers({ ...ok, stripe: {} as never })).toThrow(TypeError);
    expect(() => createSessionHandlers({ ...ok, sessions: {} as never })).toThrow(TypeError);
  });

  it('joins the payment handlers without sharing an event type, so composeHandlers keeps both', () => {
    const payments = createPaymentHandlers({
      erased: false,
      stripe: { paymentIntents: { retrieve: () => Promise.reject(new Error('x')) } },
      payments: createFirestorePaymentStore(createFakePaymentDb()),
    });
    const sessions = createSessionHandlers({
      erased: false,
      stripe: { checkout: { sessions: { retrieve: () => Promise.reject(new Error('x')) } } },
      sessions: createFirestoreSessionStore(createFakePaymentDb()),
    });
    expect(Object.keys(composeHandlers(payments, sessions)).sort()).toEqual([
      'checkout.session.async_payment_failed',
      'checkout.session.async_payment_succeeded',
      'checkout.session.completed',
      'checkout.session.expired',
      'payment_intent.canceled',
      'payment_intent.payment_failed',
      'payment_intent.processing',
      'payment_intent.succeeded',
    ]);
  });
});
