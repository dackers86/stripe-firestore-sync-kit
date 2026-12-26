import { describe, expect, it } from 'vitest';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { createWebhookHandler } from '../src/webhook/handler.js';
import { createFlagHandlers } from '../src/payments/flag-handlers.js';
import { createFirestorePaymentFlagStore } from '../src/payments/firestore-payment-flags.js';
import type {
  ChargeObject,
  FlagStripeClient,
  PaymentIntentObject,
  RefundObject,
} from '../src/payments/types.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';
import { FAKE_SECRET, eventBody, header } from './support/sign.js';
import { applyFlags } from './support/upsert.js';

const NOW_S = Math.floor(Date.parse('2026-11-19T12:00:00Z') / 1000);
const DOC = 'stripePayments/pi_test_0001';
const PAYMENT = { status: 'succeeded', amount: 1900, currency: 'gbp', firebaseUid: 'user_test_1' };

describe('the refund flags follow the latest state, not the largest seen', () => {
  const BASE = { ...PAYMENT };
  const flags = (
    refunded: boolean,
    amountRefunded: number,
    fullyRefunded: boolean,
    at: number,
  ) => ({
    refunded,
    amountRefunded,
    fullyRefunded,
    refundObservedAt: at,
  });

  it('lowers the flags when a later observation shows the refund is gone (a failed refund)', async () => {
    const db = createFakePaymentDb();
    db.docs.set('stripePayments/pi_test_1', { ...BASE });
    const store = createFirestorePaymentFlagStore(db);
    await applyFlags(store, 'pi_test_1', flags(true, 1900, true, 1000));
    await applyFlags(store, 'pi_test_1', flags(false, 0, false, 2000));
    expect(db.docs.get('stripePayments/pi_test_1')).toMatchObject({
      refunded: false,
      amountRefunded: 0,
      fullyRefunded: false,
      refundObservedAt: 2000,
    });
  });

  it('follows a partial refund that is reduced, and never lets an older observation replace a newer one', async () => {
    const db = createFakePaymentDb();
    db.docs.set('stripePayments/pi_test_1', { ...BASE });
    const store = createFirestorePaymentFlagStore(db);
    const before = await store.revision('pi_test_1');
    await applyFlags(store, 'pi_test_1', flags(true, 500, false, 2000));
    // a write of what was fetched before that one, arriving late, also with a later time
    expect(await store.applyFlags('pi_test_1', flags(true, 1900, true, 9000), before)).toBe(
      'conflict',
    );
    expect(db.docs.get('stripePayments/pi_test_1')).toMatchObject({
      amountRefunded: 500,
      fullyRefunded: false,
      refundObservedAt: 2000,
    });
    await applyFlags(store, 'pi_test_1', flags(true, 300, false, 3000));
    expect(db.docs.get('stripePayments/pi_test_1')).toMatchObject({ amountRefunded: 300 });
  });

  it('leaves the dispute flags alone when the refund flags go down', async () => {
    const db = createFakePaymentDb();
    db.docs.set('stripePayments/pi_test_1', { ...BASE });
    const store = createFirestorePaymentFlagStore(db);
    await applyFlags(store, 'pi_test_1', {
      disputed: true,
      dispute: { status: 'lost', observedAt: 5 },
    });
    await applyFlags(store, 'pi_test_1', flags(true, 500, false, 1000));
    await applyFlags(store, 'pi_test_1', flags(false, 0, false, 2000));
    expect(db.docs.get('stripePayments/pi_test_1')).toMatchObject({
      disputed: true,
      disputeStatus: 'lost',
      refunded: false,
    });
  });
});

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
const refund = (o: Partial<RefundObject> = {}): RefundObject => ({
  id: 're_test_0001',
  charge: 'ch_test_0001',
  payment_intent: 'pi_test_0001',
  status: 'failed',
  ...o,
});
const intent: PaymentIntentObject = {
  id: 'pi_test_0001',
  status: 'succeeded',
  amount: 1900,
  currency: 'gbp',
  livemode: false,
  created: 1,
  customer: null,
  metadata: { firebaseUid: 'user_test_1' },
};

function setup(withRefunds = true) {
  const state: {
    charge: ChargeObject;
    refund: RefundObject | Error;
    clock: number;
    /** Runs once, while the next charge fetch is on its way back with what it already read. */
    during?: () => Promise<unknown>;
  } = { charge: charge(), refund: refund(), clock: 1000 };
  const calls: string[] = [];
  const stripe: FlagStripeClient = {
    charges: {
      retrieve: async (id) => {
        calls.push(`charge:${id}`);
        const seen = state.charge;
        const during = state.during;
        delete state.during;
        await during?.();
        return seen;
      },
    },
    disputes: { retrieve: () => Promise.reject(new Error('unused')) },
    paymentIntents: { retrieve: () => Promise.resolve(intent) },
    ...(withRefunds
      ? {
          refunds: {
            retrieve: (id: string) => {
              calls.push(`refund:${id}`);
              return state.refund instanceof Error
                ? Promise.reject(state.refund)
                : Promise.resolve(state.refund);
            },
          },
        }
      : {}),
  };
  const db = createFakePaymentDb();
  db.docs.set(DOC, { ...PAYMENT });
  const handlers = createFlagHandlers({
    erased: false,
    stripe,
    flags: createFirestorePaymentFlagStore(db),
    now: () => state.clock,
  });
  const handle = createWebhookHandler({
    endpointSecret: FAKE_SECRET,
    store: createMemoryEventStore(),
    handlers,
    now: () => NOW_S * 1000, // the signature check; the flag handlers use the test's own clock
  });
  const send = (id: string, type: string, object: Record<string, unknown>) => {
    const body = eventBody({ id, type, data: { object } });
    return handle({
      method: 'POST',
      headers: { 'stripe-signature': header(FAKE_SECRET, NOW_S, body) },
      rawBody: body,
    });
  };
  return { state, db, calls, send, handlers };
}

describe('the refund events: refund.created, refund.updated, refund.failed and charge.refund.updated', () => {
  it('are handled only when the Stripe client can fetch a refund', () => {
    expect(Object.keys(setup(true).handlers).sort()).toEqual([
      'charge.dispute.closed',
      'charge.dispute.created',
      'charge.dispute.updated',
      'charge.refund.updated',
      'charge.refunded',
      'refund.created',
      'refund.failed',
      'refund.updated',
    ]);
    for (const type of ['refund.created', 'refund.updated', 'refund.failed']) {
      expect(Object.keys(setup(false).handlers)).not.toContain(type);
    }
  });

  for (const type of ['refund.created', 'refund.updated']) {
    it(`${type} sets the refund flags from the charge, and a repeat delivery changes nothing`, async () => {
      const t = setup();
      t.state.charge = charge({ amount_refunded: 500, refunded: false });
      const first = await t.send('evt_test_1', type, { id: 're_test_0001', amount: 99999 });
      expect(first).toEqual({ status: 200, body: { received: true, outcome: 'applied' } });
      const once = { ...t.db.docs.get(DOC) };
      expect(once).toMatchObject({ refunded: true, amountRefunded: 500, fullyRefunded: false });
      t.state.clock = 2000;
      const calls = t.calls.length;
      const repeat = await t.send('evt_test_1', type, { id: 're_test_0001' });
      expect(repeat.body).toEqual({ received: true, duplicate: true });
      expect(t.calls).toHaveLength(calls); // nothing was fetched again
      expect(t.db.docs.get(DOC)).toEqual(once);
    });
  }

  it('a refund that fails brings the flags back down, from the charge as Stripe says it now', async () => {
    const t = setup();
    t.state.charge = charge({ amount_refunded: 1900, refunded: true });
    await t.send('evt_test_1', 'charge.refunded', { id: 'ch_test_0001' });
    expect(t.db.docs.get(DOC)).toMatchObject({ refunded: true, amountRefunded: 1900 });
    t.state.clock = 2000;
    t.state.charge = charge({ amount_refunded: 0, refunded: false });
    const r = await t.send('evt_test_2', 'refund.failed', { id: 're_test_0001', status: 'failed' });
    expect(r).toEqual({ status: 200, body: { received: true, outcome: 'applied' } });
    expect(t.calls.slice(-3)).toEqual([
      'refund:re_test_0001',
      'charge:ch_test_0001',
      'charge:ch_test_0001',
    ]);
    expect(t.db.docs.get(DOC)).toMatchObject({
      refunded: false,
      amountRefunded: 0,
      fullyRefunded: false,
    });
  });

  it('an updated refund makes the stored flags follow the latest amount, not the event body', async () => {
    const t = setup();
    await t.send('evt_test_1', 'charge.refunded', { id: 'ch_test_0001' });
    t.state.clock = 2000;
    t.state.charge = charge({ amount_refunded: 300 });
    t.state.refund = refund({ status: 'succeeded' });
    await t.send('evt_test_2', 'charge.refund.updated', { id: 're_test_0001', amount: 99999 });
    expect(t.db.docs.get(DOC)).toMatchObject({ refunded: true, amountRefunded: 300 });
  });

  it('an event delivered late cannot undo a newer state', async () => {
    const t = setup();
    t.state.charge = charge({ amount_refunded: 1900, refunded: true });
    t.state.during = () => {
      // the first fetch learns the payment; the second, which would be written, is overtaken
      t.state.during = async () => {
        t.state.charge = charge({ amount_refunded: 0, refunded: false });
        await t.send('evt_test_new', 'refund.failed', { id: 're_test_0001' });
      };
      return Promise.resolve();
    };
    await t.send('evt_test_old', 'charge.refunded', { id: 'ch_test_0001' });
    expect(t.db.docs.get(DOC)).toMatchObject({ refunded: false, amountRefunded: 0 });
  });

  it('skips a mismatched refund, one with no charge or a bad id, and writes nothing', async () => {
    const t = setup();
    const cases: [Partial<RefundObject>, string, string][] = [
      [{ id: 're_test_other' }, 're_test_0001', 'object_mismatch'],
      [{ charge: null }, 're_test_0001', 'no_charge_id'],
    ];
    for (const [over, id] of cases) {
      t.state.refund = refund(over);
      const r = await t.send(`evt_test_${over.charge === null ? 'c' : 'b'}`, 'refund.failed', {
        id,
      });
      expect(r.body).toMatchObject({ outcome: 'skipped' });
    }
    expect((await t.send('evt_test_d', 'refund.failed', { id: 'in_test_1' })).body).toMatchObject({
      outcome: 'skipped',
    });
    expect(t.db.docs.get(DOC)).toEqual(PAYMENT);
  });

  it('answers 500 when the refund fetch fails, so Stripe delivers the event again', async () => {
    const t = setup();
    t.state.refund = new Error('stripe down');
    expect((await t.send('evt_test_1', 'refund.failed', { id: 're_test_0001' })).status).toBe(500);
    expect(t.db.docs.get(DOC)).toEqual(PAYMENT);
  });
});
