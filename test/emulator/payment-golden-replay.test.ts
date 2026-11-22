import { describe, expect, it } from 'vitest';
import { createFirestorePaymentFlagStore } from '../../src/payments/firestore-payment-flags.js';
import { createFirestorePaymentStore } from '../../src/payments/firestore-payment-store.js';
import { createFirestoreSessionStore } from '../../src/payments/firestore-session-store.js';
import { createFlagHandlers } from '../../src/payments/flag-handlers.js';
import { createPaymentHandlers } from '../../src/payments/handlers.js';
import { createSessionHandlers } from '../../src/payments/session-handlers.js';
import type {
  ChargeObject,
  DisputeObject,
  PaymentIntentObject,
  SessionObject,
} from '../../src/payments/types.js';
import { composeHandlers } from '../../src/webhook/compose.js';
import { createFirestoreEventStore } from '../../src/webhook/firestore-store.js';
import { createWebhookHandler } from '../../src/webhook/handler.js';
import { golden, signedRequest, withId, type GoldenEvent } from '../support/golden.js';
import { FAKE_SECRET } from '../support/sign.js';
import { emulatorDb, uniqueCollection } from './support.js';

const NOW_MS = Date.parse('2026-11-19T12:00:00Z');
const NOW_S = Math.floor(NOW_MS / 1000);

const intent = (status: string, code: string | null = null): PaymentIntentObject => ({
  id: 'pi_test_0001',
  status,
  amount: 1900,
  currency: 'gbp',
  livemode: false,
  created: 1_798_790_000,
  customer: 'cus_test_0001',
  metadata: { firebaseUid: 'user_test_1' },
  last_payment_error: code === null ? null : { code },
});
const charge = (amountRefunded: number, refunded = false): ChargeObject => ({
  id: 'ch_test_0001',
  payment_intent: 'pi_test_0001',
  amount: 1900,
  amount_refunded: amountRefunded,
  refunded,
  livemode: false,
});
const dispute = (status: string): DisputeObject => ({
  id: 'dp_test_0001',
  charge: 'ch_test_0001',
  payment_intent: 'pi_test_0001',
  livemode: false,
  status,
});
const session = (status: string): SessionObject => ({
  id: 'cs_test_0001',
  status,
  mode: 'payment',
  livemode: false,
  created: 1_798_790_000,
  expires_at: 1_798_876_400,
  metadata: { firebaseUid: 'user_test_1' },
});

/** What the fake Stripe answers when the kit fetches an object again. Tests change it between deliveries. */
interface World {
  intent: PaymentIntentObject;
  charge: ChargeObject;
  dispute: DisputeObject;
  session: SessionObject;
}

/**
 * The whole path on the emulator with the real handlers: a signed delivery, the webhook handler, the Firestore event record, a fetch from a fake Stripe,
 * and the Firestore payment, flag and session documents. `pause` lets a test hold one fetch open to make a late read finish after a newer one.
 */
function rig(world: Partial<World> = {}, pause?: (n: number) => Promise<void>) {
  const state: World = {
    intent: intent('succeeded'),
    charge: charge(0),
    dispute: dispute('needs_response'),
    session: session('expired'),
    ...world,
  };
  const db = emulatorDb();
  const events = uniqueCollection('golden_events');
  const payments = uniqueCollection('golden_payments');
  const sessions = uniqueCollection('golden_sessions');
  const calls = { intent: 0, charge: 0, dispute: 0, session: 0 };
  const fake = {
    paymentIntents: {
      retrieve: async () => {
        calls.intent += 1;
        const read = state.intent;
        await pause?.(calls.intent);
        return read;
      },
    },
    charges: {
      retrieve: () => {
        calls.charge += 1;
        return Promise.resolve(state.charge);
      },
    },
    disputes: {
      retrieve: () => {
        calls.dispute += 1;
        return Promise.resolve(state.dispute);
      },
    },
    checkout: {
      sessions: {
        retrieve: () => {
          calls.session += 1;
          return Promise.resolve(state.session);
        },
      },
    },
  };
  let tick = 1000;
  const now = () => (tick += 1);
  const handle = createWebhookHandler({
    endpointSecret: FAKE_SECRET,
    store: createFirestoreEventStore(db, { collection: events }),
    now: () => NOW_MS,
    handlers: composeHandlers(
      createPaymentHandlers({
        stripe: fake,
        payments: createFirestorePaymentStore(db, { collection: payments }),
        now,
      }),
      createSessionHandlers({
        stripe: fake,
        sessions: createFirestoreSessionStore(db, { collection: sessions }),
        now,
      }),
      createFlagHandlers({
        stripe: fake,
        flags: createFirestorePaymentFlagStore(db, { collection: payments }),
        now,
      }),
    ),
  });
  const total = () => calls.intent + calls.charge + calls.dispute + calls.session;
  return {
    state,
    calls,
    total,
    deliver: (event: GoldenEvent) => handle(signedRequest(event, NOW_S)),
    send: (request: Parameters<typeof handle>[0]) => handle(request),
    payment: async () => (await db.collection(payments).doc('pi_test_0001').get()).data(),
    paymentCount: async () => (await db.collection(payments).get()).size,
    sessionDoc: async () => (await db.collection(sessions).doc('cs_test_0001').get()).data(),
    sessionCount: async () => (await db.collection(sessions).get()).size,
    recorded: async () => (await db.collection(events).get()).size,
    isRecorded: async (id: string) => (await db.collection(events).doc(id).get()).exists,
    eventRecord: async (id: string) => (await db.collection(events).doc(id).get()).data(),
  };
}

/** Each payment event, the state Stripe is in when it is fetched, and the payment document the kit then holds. */
const PAYMENT_EVENTS = [
  [
    'payment_intent.succeeded',
    intent('succeeded'),
    { status: 'succeeded', failureCode: null, customerId: 'cus_test_0001' },
  ],
  [
    'payment_intent.payment_failed',
    intent('requires_payment_method', 'card_declined'),
    { status: 'requires_payment_method', failureCode: 'card_declined' },
  ],
  ['payment_intent.canceled', intent('canceled'), { status: 'canceled', failureCode: null }],
  ['checkout.session.completed', intent('processing'), { status: 'processing' }],
  ['checkout.session.async_payment_succeeded', intent('succeeded'), { status: 'succeeded' }],
  [
    'checkout.session.async_payment_failed',
    intent('requires_payment_method', 'card_declined'),
    { status: 'requires_payment_method', failureCode: 'card_declined' },
  ],
] as const;

/** Each refund or dispute event and the flags it raises on a payment document that already exists. */
const FLAG_EVENTS = [
  [
    'charge.refunded',
    { charge: charge(500) },
    { refunded: true, amountRefunded: 500, fullyRefunded: false },
  ],
  [
    'charge.dispute.created',
    { dispute: dispute('needs_response') },
    { disputed: true, disputeStatus: 'needs_response' },
  ],
  [
    'charge.dispute.updated',
    { dispute: dispute('under_review') },
    { disputed: true, disputeStatus: 'under_review' },
  ],
  ['charge.dispute.closed', { dispute: dispute('won') }, { disputed: true, disputeStatus: 'won' }],
] as const;

const ALL_TYPES = [
  ...PAYMENT_EVENTS.map(([type]) => type),
  'checkout.session.expired',
  ...FLAG_EVENTS.map(([type]) => type),
] as const;

describe('payment golden events replayed on the Firestore emulator', () => {
  it.each(PAYMENT_EVENTS)(
    '%s writes the payment document Stripe describes, once',
    async (type, stripe, expected) => {
      const r = rig({ intent: stripe });
      expect((await r.deliver(golden(type))).status).toBe(200);
      expect(await r.payment()).toMatchObject({
        amount: 1900,
        currency: 'gbp',
        firebaseUid: 'user_test_1',
        ...expected,
      });
      expect(await r.paymentCount()).toBe(1);
      expect(await r.recorded()).toBe(1);
    },
  );

  it('checkout.session.expired records the expired session and no payment', async () => {
    const r = rig();
    expect((await r.deliver(golden('checkout.session.expired'))).status).toBe(200);
    expect(await r.sessionDoc()).toMatchObject({
      status: 'expired',
      mode: 'payment',
      firebaseUid: 'user_test_1',
      expiresAt: 1_798_876_400,
    });
    expect(await r.paymentCount()).toBe(0);
    expect(await r.recorded()).toBe(1);
  });

  it.each(FLAG_EVENTS)(
    '%s raises its flags on the payment document and keeps the payment fields',
    async (type, stripe, expected) => {
      const r = rig(stripe);
      await r.deliver(golden('payment_intent.succeeded'));
      expect((await r.deliver(golden(type))).status).toBe(200);
      expect(await r.payment()).toMatchObject({ status: 'succeeded', amount: 1900, ...expected });
      expect(await r.paymentCount()).toBe(1);
      expect(await r.recorded()).toBe(2);
    },
  );

  it('a dispute walks through created, updated and closed and ends with the closed status', async () => {
    const r = rig();
    await r.deliver(golden('payment_intent.succeeded'));
    for (const [type, stripe, expected] of FLAG_EVENTS) {
      if (!('dispute' in stripe)) continue;
      r.state.dispute = stripe.dispute;
      await r.deliver(golden(type));
      expect(await r.payment()).toMatchObject(expected);
    }
    expect(await r.recorded()).toBe(4);
  });

  it.each(ALL_TYPES)(
    'duplicate delivery of %s is answered as a duplicate, changes nothing and does not fetch again',
    async (type) => {
      const r = rig({
        intent: intent('succeeded'),
        charge: charge(500),
        session: session('expired'),
      });
      await r.deliver(golden('payment_intent.succeeded'));
      const first = await r.deliver(withId(golden(type), 'evt_test_first'));
      expect(first.status).toBe(200);
      const fetched = r.total();
      const before = [await r.payment(), await r.sessionDoc()];
      const again = await r.deliver(withId(golden(type), 'evt_test_first'));
      expect(again.status).toBe(200);
      expect(again.body).toMatchObject({ duplicate: true });
      expect(r.total()).toBe(fetched);
      expect([await r.payment(), await r.sessionDoc()]).toEqual(before);
      expect(await r.recorded()).toBe(2);
    },
  );

  it('the body of an event is never trusted: a succeeded event while Stripe says the payment failed stores the failure', async () => {
    const r = rig({ intent: intent('requires_payment_method', 'card_declined') });
    await r.deliver(golden('payment_intent.succeeded'));
    expect(await r.payment()).toMatchObject({
      status: 'requires_payment_method',
      failureCode: 'card_declined',
    });
  });

  it('an expiry event for a session Stripe says is complete writes nothing and is recorded as skipped', async () => {
    const r = rig({ session: session('complete') });
    const event = golden('checkout.session.expired');
    expect((await r.deliver(event)).body).toMatchObject({ outcome: 'skipped' });
    expect(await r.eventRecord(event.id)).toMatchObject({
      outcome: 'skipped',
      skipCode: 'not_expired',
    });
    expect(await r.sessionCount()).toBe(0);
    expect(await r.recorded()).toBe(1);
  });
});
