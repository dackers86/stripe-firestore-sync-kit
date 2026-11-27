import Stripe from 'stripe';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STRIPE_API_VERSION } from '../../src/checkout/stripe-client.js';
import { createFirestorePaymentStore } from '../../src/payments/firestore-payment-store.js';
import { createPaymentHandlers } from '../../src/payments/handlers.js';
import { createPaymentStripeClient } from '../../src/payments/stripe-client.js';
import { createWebhookHandler } from '../../src/webhook/handler.js';
import { createMemoryEventStore } from '../../src/webhook/memory-store.js';
import { emulatorDb, uniqueCollection } from '../emulator/support.js';
import {
  TAG_KEY,
  createCleanup,
  integrationKey,
  runTag,
  startForwarding,
  startWebhookServer,
  waitFor,
} from './support.js';
import { ifOwned, owned } from './own.js';

const key = integrationKey();
const EVENTS = [
  'payment_intent.succeeded',
  'payment_intent.payment_failed',
  'payment_intent.canceled',
];

describe.skipIf(key === undefined)(
  'one-off payment: Stripe test API -> signed webhook -> Firestore',
  () => {
    const cleanup = createCleanup();
    const tag = runTag();
    const collection = uniqueCollection('payments');
    const uid = `user_${tag}`;
    let stripe: Stripe;
    let customer: string;
    let stopForwarding: () => void = () => undefined;
    let stopServer: () => Promise<void> = () => Promise.resolve();

    beforeAll(async () => {
      stripe = new Stripe(key ?? '', { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 3 });
      const db = emulatorDb();
      // The signing secret is known only after the forwarder starts, and the forwarder needs the server's address: the server
      // passes each request to whichever handler is set by then.
      let handle: Parameters<typeof startWebhookServer>[0] = () =>
        Promise.resolve({ status: 503, body: { error: 'not_ready' } });
      const server = await startWebhookServer((request) => handle(request));
      stopServer = server.stop;
      const forwarding = await startForwarding(key ?? '', server.url, EVENTS);
      handle = createWebhookHandler({
        endpointSecret: forwarding.secret,
        store: createMemoryEventStore(),
        handlers: createPaymentHandlers({
          erased: false,
          stripe: createPaymentStripeClient(key),
          payments: createFirestorePaymentStore(db, { collection }),
        }),
      });
      stopForwarding = forwarding.stop;
      const created = await stripe.customers.create({
        metadata: { [TAG_KEY]: tag, firebaseUid: uid },
      });
      customer = created.id;
      cleanup.add('delete customer', () =>
        ifOwned(stripe.customers, customer, (one) => stripe.customers.del(one)),
      );
    });

    afterAll(async () => {
      stopForwarding();
      await stopServer();
      await cleanup.run();
    });

    const documentOf = (id: string, what: string) =>
      waitFor(async () => {
        const snap = await emulatorDb().collection(collection).doc(id).get();
        return snap.exists ? snap.data() : undefined;
      }, what);

    it('writes a succeeded payment document after a payment with the Stripe test card', async () => {
      const intent = await stripe.paymentIntents.create({
        amount: 1900,
        currency: 'gbp',
        customer,
        payment_method: 'pm_card_visa',
        confirm: true,
        automatic_payment_methods: { enabled: true, allow_redirects: 'never' },
        metadata: { [TAG_KEY]: tag, firebaseUid: uid },
      });
      expect(await documentOf(intent.id, 'the payment document')).toMatchObject({
        status: 'succeeded',
        amount: 1900,
        currency: 'gbp',
      });
    });

    it('writes the failure code after a declined test card', async () => {
      const failed = await stripe.paymentIntents
        .create({
          amount: 2500,
          currency: 'gbp',
          customer,
          payment_method: 'pm_card_chargeDeclined',
          confirm: true,
          automatic_payment_methods: { enabled: true, allow_redirects: 'never' },
          metadata: { [TAG_KEY]: tag, firebaseUid: uid },
        })
        .then(
          () => undefined,
          (error: unknown) => (error as { payment_intent?: { id: string } }).payment_intent,
        );
      if (failed === undefined) throw new Error('the declined card did not fail');
      expect(await documentOf(failed.id, 'the failed payment document')).toMatchObject({
        status: 'requires_payment_method',
        failureCode: 'card_declined',
      });
    });

    it('writes a canceled payment document after a payment that was never confirmed is canceled', async () => {
      const intent = await stripe.paymentIntents.create({
        amount: 1700,
        currency: 'gbp',
        customer,
        metadata: { [TAG_KEY]: tag, firebaseUid: uid },
      });
      await stripe.paymentIntents.cancel(await owned(stripe.paymentIntents, intent.id));
      expect(await documentOf(intent.id, 'the canceled payment document')).toMatchObject({
        status: 'canceled',
        amount: 1700,
        currency: 'gbp',
      });
    });
  },
);
