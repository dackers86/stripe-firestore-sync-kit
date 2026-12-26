import { describe, expect, it } from 'vitest';
import { createInvoiceHandlers } from '../../src/invoices/handlers.js';
import { createFirestoreInvoiceStore } from '../../src/invoices/firestore-invoice-store.js';
import { createFirestorePaymentFlagStore } from '../../src/payments/firestore-payment-flags.js';
import { createFirestorePaymentStore } from '../../src/payments/firestore-payment-store.js';
import { createFlagHandlers } from '../../src/payments/flag-handlers.js';
import { createPaymentHandlers } from '../../src/payments/handlers.js';
import type { EventHandler, WebhookEvent } from '../../src/webhook/handler.js';
import { emulatorDb, uniqueCollection } from './support.js';

const MINUTE = 60_000;
const event = (type: string, object: Record<string, unknown>): WebhookEvent => ({
  id: 'evt_test_1',
  type,
  livemode: false,
  data: { object },
});

describe('invoices and flags on the emulator, with clocks a minute apart', () => {
  it('ends in the newer invoice when a slow handler with a clock ahead overlaps a later one', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('invoices');
    let state = { status: 'open', amount: 100 };
    let during: (() => Promise<unknown>) | undefined;
    const handle = (offset: number) =>
      createInvoiceHandlers({
        erased: false,
        invoices: createFirestoreInvoiceStore(db, { collection }),
        now: () => Date.now() + offset,
        stripe: {
          invoices: {
            retrieve: async (id) => {
              const seen = state;
              const run = during;
              during = undefined;
              await run?.();
              return {
                id,
                status: seen.status,
                amount_due: seen.amount,
                amount_paid: 0,
                currency: 'eur',
                livemode: false,
                created: 1,
                customer: null,
                subscription: null,
                subscription_metadata: { firebaseUid: 'user_test_1' },
              };
            },
          },
        },
      })['invoice.finalized']?.(event('invoice.finalized', { id: 'in_test_1' }));
    await handle(0);
    during = async () => {
      state = { status: 'uncollectible', amount: 200 };
      await handle(-MINUTE);
    };
    await handle(MINUTE);
    expect((await db.collection(collection).doc('in_test_1').get()).data()).toMatchObject({
      status: 'uncollectible',
      amountDue: 200,
    });
  }, 60_000);

  it('ends with the newest payment, refund and dispute after rounds of events handled at once', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('payments');
    const truth = { status: 'processing', refunded: 0, dispute: 'needs_response' };
    // made just now: an old charge (a week or more) whose payment has no document yet is skipped, not retried, which would drop the flag
    const created = Math.floor(Date.now() / 1000);
    const later = (ms: number) => new Promise((done) => setTimeout(done, ms));
    /** Answers what held when the fetch began, a moment later. */
    const fetched = async (ms: number) => {
      const seen = { ...truth };
      await later(ms);
      return seen;
    };
    const retrieve = async (id: string) => {
      const seen = await fetched(40);
      return {
        id,
        status: seen.status,
        amount: 100,
        currency: 'eur',
        livemode: false,
        created,
        customer: null,
        metadata: { firebaseUid: 'user_test_1' },
      };
    };
    const instance = (offset: number) => {
      const now = () => Date.now() + offset;
      const payments = createPaymentHandlers({
        erased: false,
        payments: createFirestorePaymentStore(db, { collection }),
        now,
        stripe: { paymentIntents: { retrieve } },
      });
      const flags = createFlagHandlers({
        erased: false,
        flags: createFirestorePaymentFlagStore(db, { collection }),
        now,
        stripe: {
          paymentIntents: { retrieve },
          charges: {
            retrieve: async (id) => {
              const seen = await fetched(20);
              return {
                id,
                payment_intent: 'pi_test_1',
                created,
                amount: 100,
                amount_refunded: seen.refunded,
                refunded: seen.refunded >= 100,
                livemode: false,
              };
            },
          },
          disputes: {
            retrieve: async (id) => {
              const seen = await fetched(20);
              return {
                id,
                charge: 'ch_test_1',
                created,
                payment_intent: 'pi_test_1',
                livemode: false,
                status: seen.dispute,
              };
            },
          },
        },
      });
      return [
        [
          payments['payment_intent.succeeded'],
          event('payment_intent.succeeded', { id: 'pi_test_1' }),
        ],
        [flags['charge.refunded'], event('charge.refunded', { id: 'ch_test_1' })],
        [flags['charge.dispute.updated'], event('charge.dispute.updated', { id: 'dp_test_1' })],
      ] as [EventHandler, WebhookEvent][];
    };
    const instances = [instance(MINUTE), instance(-MINUTE)];
    /** As Stripe does with a delivery that failed: again, until it succeeds. */
    const deliver = async ([handle, sent]: [EventHandler, WebhookEvent]) => {
      for (let attempt = 0; attempt < 20; attempt += 1) {
        try {
          await handle(sent);
          return;
        } catch {
          await later(100); // no payment document yet, or the record kept changing
        }
      }
      throw new Error('a delivery never succeeded');
    };
    const rounds = [
      { status: 'processing', refunded: 0, dispute: 'needs_response' },
      { status: 'processing', refunded: 40, dispute: 'under_review' },
      { status: 'succeeded', refunded: 100, dispute: 'won' },
    ];
    const sent: Promise<void>[] = [];
    for (const [index, round] of rounds.entries()) {
      Object.assign(truth, round);
      // the clock that is ahead handles the earlier rounds, the one behind the last
      for (const delivery of instances[index === 2 ? 1 : 0] ?? []) sent.push(deliver(delivery));
      await later(15);
    }
    await Promise.all(sent);
    expect((await db.collection(collection).doc('pi_test_1').get()).data()).toMatchObject({
      status: 'succeeded',
      amountRefunded: 100,
      fullyRefunded: true,
      disputeStatus: 'won',
    });
  }, 60_000);
});
