import Stripe from 'stripe';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STRIPE_API_VERSION } from '../../src/checkout/stripe-client.js';
import { createFirestorePaymentStore } from '../../src/payments/firestore-payment-store.js';
import { createPaymentHandlers } from '../../src/payments/handlers.js';
import { createPaymentStripeClient } from '../../src/payments/stripe-client.js';
import { createFirestoreEventLedger } from '../../src/webhook/firestore-ledger.js';
import type { WebhookRequest } from '../../src/webhook/handler.js';
import { createMemoryEventQueue, type QueuedEvent } from '../../src/webhook/queue.js';
import { createQueuedWebhookHandler } from '../../src/webhook/queued.js';
import { createEventWorker } from '../../src/webhook/worker.js';
import { emulatorDb, uniqueCollection } from '../emulator/support.js';
import { TAG_KEY, createCleanup, integrationKey, runTag, startFlow, waitFor } from './support.js';
import { ifOwned } from './own.js';

const key = integrationKey();
const EVENTS = ['payment_intent.succeeded'];

describe.skipIf(key === undefined)(
  'queued function: signed webhook -> ledger and queue -> worker -> payment document',
  () => {
    const cleanup = createCleanup();
    const tag = runTag();
    const payments = uniqueCollection('payments');
    const events = uniqueCollection('events');
    const uid = `user_${tag}`;
    let stripe: Stripe;
    let customer: string;
    let stopFlow: () => Promise<void> = () => Promise.resolve();
    let stopPump: () => void = () => undefined;
    let deliver: (request: WebhookRequest) => Promise<{ status: number; body: unknown }> = () =>
      Promise.reject(new Error('not ready'));

    const queue = createMemoryEventQueue();
    /** The jobs the pump has taken, by payment id, so a test can run the worker on one again. */
    const taken = new Map<string, QueuedEvent>();
    let runWorker: (job: QueuedEvent) => Promise<{ status: string }> = () =>
      Promise.reject(new Error('not ready'));
    let enqueued = 0;
    /** The test plays the queue service: the worker only runs while `running` is true, and a job whose worker threw is put back after a short delay, as a queue retries. */
    const pump = {
      running: false,
      failFor: new Set<string>(),
      attempts: new Map<string, number>(),
    };
    /** Every request the forwarder delivered, as received (raw body and signature header). */
    const received: { request: WebhookRequest; eventId: string; paymentId: string }[] = [];

    const ledgerDoc = async (id: string) =>
      (await emulatorDb().collection(events).doc(id).get()).data();
    const paymentDoc = async (id: string) =>
      (await emulatorDb().collection(payments).doc(id).get()).data();
    const eventFor = (paymentId: string) =>
      waitFor(
        () => Promise.resolve(received.find((r) => r.paymentId === paymentId)),
        'the payment event to be delivered',
        60_000,
      );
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

    beforeAll(async () => {
      stripe = new Stripe(key ?? '', { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 3 });
      const created = await stripe.customers.create({
        metadata: { [TAG_KEY]: tag, firebaseUid: uid },
      });
      customer = created.id;
      cleanup.add('delete customer', () =>
        ifOwned(stripe.customers, customer, (one) => stripe.customers.del(one)),
      );
      const db = emulatorDb();
      const ledger = createFirestoreEventLedger(db, { collection: events });
      const paymentHandlers = createPaymentHandlers({
        erased: false,
        stripe: createPaymentStripeClient(key),
        payments: createFirestorePaymentStore(db, { collection: payments }),
      });
      const worker = createEventWorker({
        ledger,
        handlers: {
          'payment_intent.succeeded': async (event) => {
            const object = (event.data as { object?: { id?: string } }).object;
            const id = object?.id ?? '';
            pump.attempts.set(id, (pump.attempts.get(id) ?? 0) + 1);
            if (pump.failFor.has(id) && (pump.attempts.get(id) ?? 0) === 1)
              throw new Error('the handler failed once');
            return paymentHandlers['payment_intent.succeeded']?.(event);
          },
        },
      });
      runWorker = worker;
      const flow = await startFlow(key ?? '', EVENTS);
      stopFlow = flow.stop;
      const endpoint = createQueuedWebhookHandler({
        endpointSecret: flow.secret,
        ledger,
        queue: {
          enqueue: async (job: QueuedEvent) => {
            enqueued += 1;
            await queue.enqueue(job);
          },
        },
      });
      deliver = endpoint;
      flow.useHandler(async (request) => {
        const body = JSON.parse(String(request.rawBody)) as {
          id: string;
          data: { object: { id: string } };
        };
        received.push({ request, eventId: body.id, paymentId: body.data.object.id });
        return endpoint(request);
      });
      const timer = setInterval(() => {
        if (!pump.running) return;
        const job = queue.take();
        if (job === undefined) return;
        taken.set((job.event.data as { object?: { id?: string } }).object?.id ?? '', job);
        void worker(job).catch(() => {
          setTimeout(() => {
            void queue.enqueue(job);
          }, 1_000);
        });
      }, 250);
      stopPump = () => {
        clearInterval(timer);
      };
    }, 120_000);

    afterAll(async () => {
      stopPump();
      await stopFlow();
      await cleanup.run();
    }, 120_000);

    it('answers at once and records only a queued event; the payment document appears only when the worker has run', async () => {
      pump.running = false;
      const intent = await pay(1100);
      const { eventId } = await eventFor(intent.id);
      const queued = await waitFor(() => ledgerDoc(eventId), 'the queued record', 30_000);
      expect(queued).toMatchObject({ type: 'payment_intent.succeeded', outcome: 'queued' });
      expect(
        await paymentDoc(intent.id),
        'the endpoint wrote nothing but the record',
      ).toBeUndefined();
      expect(queue.jobs.length, 'one job is waiting on the queue').toBeGreaterThanOrEqual(1);

      pump.running = true;
      const doc = await waitFor(
        async () => (await paymentDoc(intent.id)) ?? undefined,
        'the worker to write the payment',
        60_000,
      );
      expect(doc).toMatchObject({
        status: 'succeeded',
        amount: 1100,
        currency: 'gbp',
        firebaseUid: uid,
      });
      expect(
        await waitFor(
          async () => {
            const record = await ledgerDoc(eventId);
            return record?.['outcome'] === 'applied' ? record : undefined;
          },
          'the record to be applied',
          30_000,
        ),
      ).toMatchObject({ outcome: 'applied' });
    }, 180_000);

    it('keeps the record queued when the worker fails, and the retry finishes it with one record', async () => {
      pump.running = true;
      const intent = await stripe.paymentIntents.create({
        amount: 2300,
        currency: 'gbp',
        customer,
        payment_method: 'pm_card_visa',
        confirm: true,
        automatic_payment_methods: { enabled: true, allow_redirects: 'never' },
        metadata: { [TAG_KEY]: tag, firebaseUid: uid },
      });
      pump.failFor.add(intent.id);
      const { eventId } = await eventFor(intent.id);
      await waitFor(
        () => Promise.resolve((pump.attempts.get(intent.id) ?? 0) >= 1 ? true : undefined),
        'the first, failing worker run',
        60_000,
      );
      const doc = await waitFor(
        async () => (await paymentDoc(intent.id)) ?? undefined,
        'the retry to write the payment',
        60_000,
      );
      expect(doc).toMatchObject({ status: 'succeeded', amount: 2300 });
      expect(pump.attempts.get(intent.id)).toBeGreaterThanOrEqual(2);
      expect(
        await waitFor(
          async () => {
            const record = await ledgerDoc(eventId);
            return record?.['outcome'] === 'applied' ? record : undefined;
          },
          'the record to be applied',
          30_000,
        ),
      ).toMatchObject({ outcome: 'applied' });
      const records = await emulatorDb()
        .collection(events)
        .where('type', '==', 'payment_intent.succeeded')
        .get();
      expect(
        records.docs.filter((d) => d.id === eventId),
        'one record for the event',
      ).toHaveLength(1);
    }, 180_000);

    it('answers a repeat of a finished event as a duplicate and enqueues nothing, and a second worker run leaves the payment and the applied record as they are', async () => {
      pump.running = true;
      const intent = await pay(3400);
      const { request, eventId } = await eventFor(intent.id);
      await waitFor(
        async () => {
          const record = await ledgerDoc(eventId);
          return record?.['outcome'] === 'applied' ? record : undefined;
        },
        'the record to be applied',
        60_000,
      );
      const job = taken.get(intent.id);
      expect(job, 'the worker took the job').toBeDefined();
      const paymentBefore = await paymentDoc(intent.id);
      expect(
        await runWorker(job as QueuedEvent),
        'a second run of the worker on an applied job',
      ).toEqual({ status: 'duplicate' });
      expect(await paymentDoc(intent.id), 'the payment document is unchanged').toEqual(
        paymentBefore,
      );
      expect(await ledgerDoc(eventId)).toMatchObject({ outcome: 'applied' });
      const before = enqueued;
      const again = await deliver(request);
      expect(again.status).toBe(200);
      expect(again.body).toMatchObject({ received: true, duplicate: true });
      expect((again.body as { queued?: boolean }).queued).toBeUndefined();
      expect(enqueued, 'no job for a finished event').toBe(before);
    }, 180_000);
  },
);
