import Stripe from 'stripe';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBackfill } from '../../src/backfill/backfill.js';
import { createStripeEventsApi } from '../../src/backfill/stripe-events.js';
import { STRIPE_API_VERSION } from '../../src/checkout/stripe-client.js';
import { createFirestorePaymentStore } from '../../src/payments/firestore-payment-store.js';
import { createPaymentHandlers } from '../../src/payments/handlers.js';
import { createPaymentStripeClient } from '../../src/payments/stripe-client.js';
import { createEventProcessor } from '../../src/webhook/handler.js';
import { createMemoryEventStore } from '../../src/webhook/memory-store.js';
import { FAKE_SECRET } from '../support/sign.js';
import { emulatorDb, uniqueCollection } from '../emulator/support.js';
import { TAG_KEY, createCleanup, integrationKey, runTag, waitFor } from './support.js';
import { ifOwned } from './own.js';

const key = integrationKey();
const TYPES = ['payment_intent.succeeded'];

describe.skipIf(key === undefined)(
  'backfill: events missed while no endpoint was listening are recovered from the Stripe Events API',
  () => {
    const cleanup = createCleanup();
    const tag = runTag();
    const collection = uniqueCollection('payments');
    const uid = `user_${tag}`;
    let stripe: Stripe;
    let customer: string;

    const document = async (id: string) =>
      (await emulatorDb().collection(collection).doc(id).get()).data();

    beforeAll(async () => {
      stripe = new Stripe(key ?? '', { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 3 });
      const created = await stripe.customers.create({
        metadata: { [TAG_KEY]: tag, firebaseUid: uid },
      });
      customer = created.id;
      cleanup.add('delete customer', () =>
        ifOwned(stripe.customers, customer, (one) => stripe.customers.del(one)),
      );
    }, 120_000);

    afterAll(async () => {
      await cleanup.run();
    }, 120_000);

    const pay = (amount: number) =>
      stripe.paymentIntents.create({
        amount,
        currency: 'gbp',
        customer,
        payment_method: 'pm_card_visa',
        confirm: true,
        automatic_payment_methods: { enabled: true, allow_redirects: 'never' },
        metadata: { [TAG_KEY]: tag, firebaseUid: uid },
      });

    it('recovers payments that no webhook delivered, once: a second run changes nothing', async () => {
      // No Stripe CLI forwarder and no server run in this test: nothing was delivered, so the two payments below are "missed".
      const first = await pay(1100);
      const second = await pay(2200);
      const store = createMemoryEventStore();
      const processEvent = createEventProcessor({
        endpointSecret: FAKE_SECRET,
        store,
        handlers: createPaymentHandlers({
          erased: false,
          stripe: createPaymentStripeClient(key),
          payments: createFirestorePaymentStore(emulatorDb(), { collection }),
        }),
      });
      const run = createBackfill({
        events: createStripeEventsApi(key),
        // The account is shared: only this test's two events are processed, and the rest are answered as recorded before.
        process: (event) =>
          [first.id, second.id].includes(
            String((event.data as { object?: { id?: unknown } }).object?.id),
          )
            ? processEvent(event)
            : Promise.resolve({ status: 'duplicate' }),
        types: TYPES,
        undeliveredOnly: false,
        pageSize: 100,
      });
      // The run is repeated until both are there in case the listing is a moment behind, which is safe because a recorded event is never
      // handled twice.
      let applied = 0;
      await waitFor(
        async () => {
          const result = await run();
          applied += result.applied;
          expect(result.refused).toBe(0);
          return (await document(first.id)) !== undefined &&
            (await document(second.id)) !== undefined
            ? result
            : undefined;
        },
        'the two missed payments to be recovered',
        90_000,
      );
      expect(applied).toBeGreaterThanOrEqual(2);
      expect(await document(first.id)).toMatchObject({
        status: 'succeeded',
        amount: 1100,
        currency: 'gbp',
        firebaseUid: uid,
      });
      expect(await document(second.id)).toMatchObject({
        status: 'succeeded',
        amount: 2200,
        currency: 'gbp',
        firebaseUid: uid,
      });

      const before = [await document(first.id), await document(second.id)];
      const again = await run();
      expect(
        again.applied,
        'every event of the first run is recorded: nothing is handled again',
      ).toBe(0);
      expect(again.duplicates).toBeGreaterThanOrEqual(2);
      expect([await document(first.id), await document(second.id)]).toEqual(before);
    }, 240_000);
  },
);
