import Stripe from 'stripe';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STRIPE_API_VERSION } from '../../src/checkout/stripe-client.js';
import { createFirestorePaymentStore } from '../../src/payments/firestore-payment-store.js';
import { createFirestoreSessionStore } from '../../src/payments/firestore-session-store.js';
import { createPaymentHandlers } from '../../src/payments/handlers.js';
import { createPaymentStripeClient } from '../../src/payments/stripe-client.js';
import { createSessionHandlers } from '../../src/payments/session-handlers.js';
import { createSessionStripeClient } from '../../src/payments/session-stripe-client.js';
import { composeHandlers } from '../../src/webhook/compose.js';
import { createWebhookHandler } from '../../src/webhook/handler.js';
import { createMemoryEventStore } from '../../src/webhook/memory-store.js';
import { emulatorDb, uniqueCollection } from '../emulator/support.js';
import {
  TAG_KEY,
  createCleanup,
  integrationKey,
  runTag,
  startFlow,
  triggerEvent,
  findSession,
  waitFor,
} from './support.js';
import { ifOwned, owned } from './own.js';

const key = integrationKey();
// Only the two Checkout events are forwarded: the payment document of the completed session must come from checkout.session.completed itself.
const EVENTS = ['checkout.session.completed', 'checkout.session.expired'];

describe.skipIf(key === undefined)(
  'checkout sessions: Stripe test API -> signed webhook -> session and payment documents',
  () => {
    const cleanup = createCleanup();
    const tag = runTag();
    const sessions = uniqueCollection('sessions');
    const payments = uniqueCollection('payments');
    const uid = `user_${tag}`;
    let stripe: Stripe;
    let stopFlow: () => Promise<void> = () => Promise.resolve();

    beforeAll(async () => {
      stripe = new Stripe(key ?? '', { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 3 });
      const db = emulatorDb();
      const flow = await startFlow(key ?? '', EVENTS);
      stopFlow = flow.stop;
      flow.useHandler(
        createWebhookHandler({
          endpointSecret: flow.secret,
          store: createMemoryEventStore(),
          handlers: composeHandlers(
            createPaymentHandlers({
              erased: false,
              stripe: createPaymentStripeClient(key),
              payments: createFirestorePaymentStore(db, { collection: payments }),
            }),
            createSessionHandlers({
              erased: false,
              stripe: createSessionStripeClient(key),
              sessions: createFirestoreSessionStore(db, { collection: sessions }),
            }),
          ),
        }),
      );
    }, 120_000);

    afterAll(async () => {
      await stopFlow();
      await cleanup.run();
    }, 120_000);

    it('stores an expired Checkout session with its mode, user and times, and creates no payment', async () => {
      // a real product and price (Stripe cannot archive the product it makes for inline price data), archived at the end
      const product = await stripe.products.create({
        name: `Kit test ${tag}`,
        metadata: { [TAG_KEY]: tag },
      });
      cleanup.add('archive product', () =>
        ifOwned(stripe.products, product.id, (one) =>
          stripe.products.update(one, { active: false }),
        ),
      );
      const price = await stripe.prices.create({
        product: product.id,
        currency: 'gbp',
        unit_amount: 1000,
        metadata: { [TAG_KEY]: tag },
      });
      cleanup.add('archive price', () =>
        ifOwned(stripe.prices, price.id, (one) => stripe.prices.update(one, { active: false })),
      );
      const session = await stripe.checkout.sessions.create({
        mode: 'payment',
        line_items: [{ quantity: 1, price: price.id }],
        success_url: 'https://example.test/success',
        cancel_url: 'https://example.test/cancel',
        metadata: { [TAG_KEY]: tag, firebaseUid: uid },
      });
      expect(session.status, 'a new session is open: nothing is stored for it').toBe('open');
      await stripe.checkout.sessions.expire(await owned(stripe.checkout.sessions, session.id));
      const doc = await waitFor(
        async () => {
          const snap = await emulatorDb().collection(sessions).doc(session.id).get();
          return snap.exists ? snap.data() : undefined;
        },
        'the expired session document',
        60_000,
      );
      expect(doc).toMatchObject({ status: 'expired', mode: 'payment', firebaseUid: uid });
      expect(typeof doc['created']).toBe('number');
      expect(typeof doc['expiresAt']).toBe('number');
      const payment = await emulatorDb().collection(payments).where('firebaseUid', '==', uid).get();
      expect(payment.empty, 'an expired session has no payment').toBe(true);
    }, 120_000);

    it('stores the payment of a completed Checkout session (completed through the Stripe CLI, as the hosted page cannot be driven here)', async () => {
      // `stripe trigger` creates a product, price and Checkout session in payment mode and pays it through the hosted page's own steps; the user id is
      // added to the session and payment metadata (the kit reads it from the payment) so the kit can attach the payment to a user. Whatever the test sees or not, the product behind the session's line
      // item is looked up afterwards and archived.
      const runId = `${uid}_paid`;
      try {
        await triggerEvent(
          key ?? '',
          'checkout.session.completed',
          [
            `checkout_session:metadata[firebaseUid]=${runId}`,
            `checkout_session:payment_intent_data[metadata][firebaseUid]=${runId}`,
          ],
          tag,
        );
        const doc = await waitFor(
          async () => {
            const found = await emulatorDb()
              .collection(payments)
              .where('firebaseUid', '==', runId)
              .get();
            const first = found.docs[0];
            return first?.data()['status'] === 'succeeded' ? first.data() : undefined;
          },
          'the payment document of the completed session',
          90_000,
        );
        expect(doc).toMatchObject({ status: 'succeeded', firebaseUid: runId });
        expect(typeof doc['amount']).toBe('number');
        expect(typeof doc['currency']).toBe('string');
        const mine = await findSession(
          stripe,
          (found) => found.metadata?.['firebaseUid'] === runId,
        );
        expect(mine?.status, 'the completed session is found by its metadata').toBe('complete');
      } finally {
        const found = await findSession(stripe, (x) => x.metadata?.['firebaseUid'] === runId);
        if (found !== undefined) {
          const items = await stripe.checkout.sessions.listLineItems(found.id, {
            expand: ['data.price.product'],
          });
          for (const item of items.data) {
            const product = item.price?.product;
            if (typeof product === 'object' && !('deleted' in product)) {
              cleanup.add('archive product', () =>
                ifOwned(stripe.products, product.id, (one) =>
                  stripe.products.update(one, { active: false }),
                ),
              );
            }
          }
        }
      }
    }, 180_000);
  },
);
