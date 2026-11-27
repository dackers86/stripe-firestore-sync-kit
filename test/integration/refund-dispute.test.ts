import Stripe from 'stripe';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STRIPE_API_VERSION } from '../../src/checkout/stripe-client.js';
import { createFlagHandlers } from '../../src/payments/flag-handlers.js';
import { createFlagStripeClient } from '../../src/payments/flag-stripe-client.js';
import { createFirestorePaymentFlagStore } from '../../src/payments/firestore-payment-flags.js';
import { createFirestorePaymentStore } from '../../src/payments/firestore-payment-store.js';
import { createPaymentHandlers } from '../../src/payments/handlers.js';
import { createPaymentStripeClient } from '../../src/payments/stripe-client.js';
import { composeHandlers } from '../../src/webhook/compose.js';
import { createWebhookHandler } from '../../src/webhook/handler.js';
import { createMemoryEventStore } from '../../src/webhook/memory-store.js';
import { emulatorDb, uniqueCollection } from '../emulator/support.js';
import { TAG_KEY, createCleanup, integrationKey, runTag, startFlow, waitFor } from './support.js';
import { ifOwned } from './own.js';

const key = integrationKey();
const EVENTS = [
  'payment_intent.succeeded',
  'payment_intent.payment_failed',
  'charge.refunded',
  'charge.dispute.created',
  'charge.dispute.updated',
  'charge.dispute.closed',
];

describe.skipIf(key === undefined)(
  'refunds and disputes: Stripe test API -> signed webhook -> flags on the payment document',
  () => {
    const cleanup = createCleanup();
    const tag = runTag();
    const collection = uniqueCollection('payments');
    const uid = `user_${tag}`;
    let stripe: Stripe;
    let customer: string;
    let stopFlow: () => Promise<void> = () => Promise.resolve();

    const read = (id: string, ready: (d: Record<string, unknown>) => boolean, what: string) =>
      waitFor(
        async () => {
          const snap = await emulatorDb().collection(collection).doc(id).get();
          const data = snap.exists ? snap.data() : undefined;
          return data !== undefined && ready(data) ? data : undefined;
        },
        what,
        90_000,
      );

    /** A paid test payment of 1900 pence with the given Stripe test card; its document is waited for before anything else happens to it. */
    async function pay(card: string) {
      const intent = await stripe.paymentIntents.create({
        amount: 1900,
        currency: 'gbp',
        customer,
        payment_method: card,
        confirm: true,
        automatic_payment_methods: { enabled: true, allow_redirects: 'never' },
        metadata: { [TAG_KEY]: tag, firebaseUid: uid },
      });
      await read(intent.id, (d) => d['status'] === 'succeeded', 'the payment document');
      return intent.id;
    }

    beforeAll(async () => {
      stripe = new Stripe(key ?? '', { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 3 });
      const db = emulatorDb();
      // A refund or dispute event can arrive before the payment document exists: the flag handler then fails on purpose and Stripe delivers
      // the event again. The CLI forwarder does not retry, so the harness delivers the same request again after a server error, as Stripe would.
      const flow = await startFlow(key ?? '', EVENTS, { redeliver: { times: 6, delayMs: 3_000 } });
      stopFlow = flow.stop;
      flow.useHandler(
        createWebhookHandler({
          endpointSecret: flow.secret,
          store: createMemoryEventStore(),
          handlers: composeHandlers(
            createPaymentHandlers({
              erased: false,
              stripe: createPaymentStripeClient(key),
              payments: createFirestorePaymentStore(db, { collection }),
            }),
            createFlagHandlers({
              erased: false,
              stripe: createFlagStripeClient(key),
              flags: createFirestorePaymentFlagStore(db, { collection }),
            }),
          ),
        }),
      );
      const created = await stripe.customers.create({
        metadata: { [TAG_KEY]: tag, firebaseUid: uid },
      });
      customer = created.id;
      cleanup.add('delete customer', () =>
        ifOwned(stripe.customers, customer, (one) => stripe.customers.del(one)),
      );
    }, 120_000);

    afterAll(async () => {
      await stopFlow();
      await cleanup.run();
    }, 120_000);

    it('flags a partial refund with its amount, then a full refund as fully refunded', async () => {
      const id = await pay('pm_card_visa');
      await stripe.refunds.create({ payment_intent: id, amount: 500 });
      expect(
        await read(id, (d) => d['refunded'] === true, 'the partial refund flag'),
      ).toMatchObject({
        status: 'succeeded',
        refunded: true,
        amountRefunded: 500,
        fullyRefunded: false,
      });
      await stripe.refunds.create({ payment_intent: id, amount: 1400 });
      const full = await read(id, (d) => d['fullyRefunded'] === true, 'the full refund flag');
      expect(full).toMatchObject({ refunded: true, amountRefunded: 1900, fullyRefunded: true });
      expect(
        full['status'],
        'a refund does not change the payment status the payment handler wrote',
      ).toBe('succeeded');
    }, 180_000);

    it('flags a dispute and stores its status, then the closed status', async () => {
      const id = await pay('pm_card_createDispute');
      const dispute = await waitFor(
        async () => (await stripe.disputes.list({ payment_intent: id, limit: 1 })).data[0],
        'the dispute to be created',
        60_000,
      );
      const opened = await read(id, (d) => d['disputed'] === true, 'the dispute flag');
      expect(opened).toMatchObject({ disputed: true, status: 'succeeded' });
      expect(typeof opened['disputeStatus']).toBe('string');
      await stripe.disputes.close(dispute.id);
      expect(
        await read(id, (d) => d['disputeStatus'] === 'lost', 'the closed dispute status'),
      ).toMatchObject({ disputed: true, disputeStatus: 'lost' });
    }, 240_000);
  },
);
