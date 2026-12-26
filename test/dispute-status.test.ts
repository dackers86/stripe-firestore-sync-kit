import { describe, expect, it } from 'vitest';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { createWebhookHandler, type LogEntry } from '../src/webhook/handler.js';
import { createFlagHandlers } from '../src/payments/flag-handlers.js';
import { createFirestorePaymentFlagStore } from '../src/payments/firestore-payment-flags.js';
import type {
  ChargeObject,
  DisputeObject,
  FlagStripeClient,
  PaymentIntentObject,
} from '../src/payments/types.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';
import { FAKE_SECRET, eventBody, header } from './support/sign.js';

const NOW_MS = Date.parse('2026-11-20T12:00:00Z');
const NOW_S = Math.floor(NOW_MS / 1000);
const DOC = 'stripePayments/pi_test_0001';
const PAYMENT = { status: 'succeeded', amount: 1900, currency: 'gbp', firebaseUid: 'user_test_1' };

const dispute = (over: Partial<DisputeObject> = {}): DisputeObject => ({
  id: 'dp_test_0001',
  charge: 'ch_test_0001',
  created: NOW_S - 3600,
  payment_intent: 'pi_test_0001',
  livemode: false,
  status: 'needs_response',
  ...over,
});

function setup(first: DisputeObject = dispute(), withDoc = true) {
  /** `during` runs once, while the next fetch is on its way back with what it already read. */
  const state: { dispute: DisputeObject; error?: Error; during?: () => Promise<unknown> } = {
    dispute: first,
  };
  const calls: string[] = [];
  const charge: ChargeObject = {
    id: 'ch_test_0001',
    payment_intent: 'pi_test_0001',
    created: NOW_S - 3600,
    amount: 1900,
    amount_refunded: 0,
    refunded: false,
    livemode: false,
  };
  const intent: PaymentIntentObject = {
    id: 'pi_test_0001',
    status: 'succeeded',
    amount: 1900,
    currency: 'gbp',
    livemode: false,
    created: Math.floor(NOW_MS / 1000) - 3600,
    customer: null,
    metadata: { firebaseUid: 'user_test_1' },
  };
  const stripe: FlagStripeClient = {
    charges: { retrieve: () => Promise.resolve(charge) },
    disputes: {
      async retrieve(id) {
        calls.push(id);
        if (state.error) throw state.error;
        const seen = state.dispute;
        const during = state.during;
        delete state.during;
        await during?.();
        return seen;
      },
    },
    paymentIntents: { retrieve: () => Promise.resolve(intent) },
  };
  const clock = { ms: NOW_MS };
  const db = createFakePaymentDb();
  if (withDoc) db.docs.set(DOC, { ...PAYMENT });
  const logs: LogEntry[] = [];
  const handle = createWebhookHandler({
    endpointSecret: FAKE_SECRET,
    store: createMemoryEventStore(),
    handlers: createFlagHandlers({
      erased: false,
      stripe,
      flags: createFirestorePaymentFlagStore(db),
      now: () => clock.ms,
    }),
    now: () => clock.ms,
    log: (e) => logs.push(e),
  });
  const send = (
    id: string,
    type: string,
    object: Record<string, unknown> = { id: 'dp_test_0001', object: 'dispute' },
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

describe.each(['charge.dispute.created', 'charge.dispute.updated', 'charge.dispute.closed'])(
  '%s',
  (type) => {
    it('fetches the dispute again and records its status on the payment, not what the event body says', async () => {
      const t = setup(dispute({ status: 'under_review' }));
      const response = await t.send('evt_test_d1', type, { id: 'dp_test_0001', status: 'won' });
      expect(response.body).toEqual({ received: true, outcome: 'applied' });
      expect(t.calls).toEqual(['dp_test_0001', 'dp_test_0001']); // to learn the payment, then to write
      expect(t.db.docs.get(DOC)).toEqual({
        ...PAYMENT,
        disputed: true,
        disputeStatus: 'under_review',
        disputeObservedAt: NOW_MS,
        disputeRevision: expect.any(String) as unknown,
      });
    });

    it('is repeat-safe: a repeat delivery fetches and writes nothing more', async () => {
      const t = setup();
      await t.send('evt_test_d1', type);
      expect((await t.send('evt_test_d1', type)).body).toEqual({ received: true, duplicate: true });
      expect(t.calls).toHaveLength(2);
      expect(t.db.transactions).toBe(2); // the revisions and the write, once
    });
  },
);

describe('the dispute status over time', () => {
  it('follows the lifecycle: needs response, under review, then closed as won or lost', async () => {
    const t = setup(dispute({ status: 'needs_response' }));
    await t.send('evt_test_1', 'charge.dispute.created');
    t.state.dispute = dispute({ status: 'under_review' });
    t.clock.ms += 1_000;
    await t.send('evt_test_2', 'charge.dispute.updated');
    expect(t.db.docs.get(DOC)).toMatchObject({ disputeStatus: 'under_review' });
    t.state.dispute = dispute({ status: 'lost' });
    t.clock.ms += 1_000;
    await t.send('evt_test_3', 'charge.dispute.closed');
    expect(t.db.docs.get(DOC)).toMatchObject({
      disputed: true,
      disputeStatus: 'lost',
      disputeObservedAt: NOW_MS + 2_000,
    });
  });

  it('keeps the newer status when a fetch that began before it is written later (out of order)', async () => {
    const t = setup(dispute({ status: 'needs_response' }));
    // the first fetch learns the payment; the second, which would be written, is overtaken
    t.state.during = () => {
      t.state.during = async () => {
        t.state.dispute = dispute({ status: 'won' });
        await t.send('evt_test_2', 'charge.dispute.closed');
      };
      return Promise.resolve();
    };
    await t.send('evt_test_1', 'charge.dispute.created');
    expect(t.db.docs.get(DOC)).toMatchObject({ disputed: true, disputeStatus: 'won' });
  });

  it('never lowers the disputed flag, whatever the status', async () => {
    const t = setup(dispute({ status: 'won' }));
    await t.send('evt_test_1', 'charge.dispute.closed');
    expect(t.db.docs.get(DOC)).toMatchObject({ disputed: true, disputeStatus: 'won' });
  });

  it('records only a known status word, null for any other', async () => {
    for (const status of [
      'warning_needs_response',
      'warning_under_review',
      'warning_closed',
      'needs_response',
      'under_review',
      'appeal_needs_response',
      'appeal_under_review',
      'won',
      'lost',
      'prevented',
    ]) {
      const t = setup(dispute({ status }));
      await t.send('evt_test_1', 'charge.dispute.updated');
      expect(t.db.docs.get(DOC), status).toMatchObject({ disputeStatus: status });
    }
    for (const status of ['something_new', '', 'WON', null]) {
      const t = setup(dispute({ status }));
      await t.send('evt_test_1', 'charge.dispute.updated');
      expect(t.db.docs.get(DOC), String(status)).toMatchObject({
        disputed: true,
        disputeStatus: null,
      });
    }
  });

  it('writes no status when the fetched dispute carries none, and leaves the payment fields alone', async () => {
    const bare: Record<string, unknown> = { ...dispute() };
    delete bare['status'];
    const t = setup(bare as unknown as DisputeObject);
    await t.send('evt_test_1', 'charge.dispute.created');
    expect(t.db.docs.get(DOC)).toEqual({ ...PAYMENT, disputed: true });
  });

  it('answers 500 and writes nothing when Stripe fails, and the retry works', async () => {
    const t = setup();
    t.state.error = new Error('stripe down');
    expect((await t.send('evt_test_1', 'charge.dispute.closed')).status).toBe(500);
    expect(t.db.docs.get(DOC)).toEqual(PAYMENT);
    delete t.state.error;
    expect((await t.send('evt_test_1', 'charge.dispute.closed')).status).toBe(200);
    expect(t.db.docs.get(DOC)).toMatchObject({ disputed: true });
  });

  it('is retried until the payment document exists, and skips a live dispute', async () => {
    const t = setup(dispute(), false);
    expect((await t.send('evt_test_1', 'charge.dispute.updated')).status).toBe(500);
    expect(t.db.docs.size).toBe(0);
    const live = setup(dispute({ livemode: true }));
    await live.send('evt_test_1', 'charge.dispute.updated');
    expect(live.db.docs.get(DOC)).toEqual(PAYMENT);
    expect(live.logs.at(-1)).toMatchObject({ code: 'skipped', reason: 'live_object' });
  });

  it('registers the two new events next to the others', () => {
    const noop = (): never => {
      throw new Error('x');
    };
    const handlers = createFlagHandlers({
      erased: false,
      stripe: {
        charges: { retrieve: noop },
        disputes: { retrieve: noop },
        paymentIntents: { retrieve: noop },
      },
      flags: {
        revision: () => Promise.resolve({ refund: 'absent', dispute: 'absent' }),
        applyFlags: noop,
      },
    });
    expect(Object.keys(handlers).sort()).toEqual([
      'charge.dispute.closed',
      'charge.dispute.created',
      'charge.dispute.updated',
      'charge.refunded',
    ]);
  });
});
