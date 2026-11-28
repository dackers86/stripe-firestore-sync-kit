import Stripe from 'stripe';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STRIPE_API_VERSION } from '../../src/checkout/stripe-client.js';
import { createFirestoreSubscriptionStore } from '../../src/subscriptions/firestore-store.js';
import { createStripeSubscriptionSource } from '../../src/subscriptions/stripe-source.js';
import { createSubscriptionHandlers } from '../../src/subscriptions/sync.js';
import { createWebhookHandler, type WebhookRequest } from '../../src/webhook/handler.js';
import { createMemoryEventStore } from '../../src/webhook/memory-store.js';
import { emulatorDb, uniqueCollection } from '../emulator/support.js';
import { TAG_KEY, createCleanup, integrationKey, runTag, startFlow, waitFor } from './support.js';
import { ifOwned, owned } from './own.js';

const key = integrationKey();
const EVENTS = [
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'invoice.paid',
];

describe.skipIf(key === undefined)(
  'duplicate and out-of-order events: Stripe test API -> signed webhook -> Firestore',
  () => {
    const cleanup = createCleanup();
    const tag = runTag();
    const collection = uniqueCollection('subscriptions');
    let stripe: Stripe;
    let stopFlow: () => Promise<void> = () => Promise.resolve();
    let price: string;
    let deliver: (request: WebhookRequest) => Promise<{ status: number; body: unknown }> = () =>
      Promise.reject(new Error('not ready'));
    /** Every request the forwarder delivered, kept as received (raw body and signature header), so one can be delivered again. */
    const received: WebhookRequest[] = [];
    const gate = {
      armed: false,
      active: 0,
      held: Promise.resolve(),
      signal: (): void => undefined,
      release: (): void => undefined,
      released: Promise.resolve(),
      arm() {
        this.armed = true;
        this.held = new Promise((resolve) => {
          this.signal = resolve;
        });
        this.released = new Promise((resolve) => {
          this.release = () => {
            resolve();
          };
        });
      },
    };

    const typeOf = (request: WebhookRequest): string =>
      String((JSON.parse(String(request.rawBody)) as { type?: unknown }).type);
    const doc = (id: string, ready: (d: Record<string, unknown>) => boolean, what: string) =>
      waitFor(
        async () => {
          const snap = await emulatorDb().collection(collection).doc(id).get();
          const data = snap.exists ? snap.data() : undefined;
          return data !== undefined && ready(data) ? data : undefined;
        },
        what,
        60_000,
      );
    const idle = async () => {
      await waitFor(
        () => Promise.resolve(gate.active === 0 ? true : undefined),
        'handlers to finish',
        60_000,
      );
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      await waitFor(
        () => Promise.resolve(gate.active === 0 ? true : undefined),
        'handlers to finish again',
        60_000,
      );
    };

    async function subscribe() {
      const customer = await stripe.customers.create({
        metadata: { [TAG_KEY]: tag, firebaseUid: `user_${tag}` },
      });
      cleanup.add('delete customer', () =>
        ifOwned(stripe.customers, customer.id, (one) => stripe.customers.del(one)),
      );
      const method = await stripe.paymentMethods.attach('pm_card_visa', {
        customer: await owned(stripe.customers, customer.id),
      });
      await stripe.customers.update(await owned(stripe.customers, customer.id), {
        invoice_settings: { default_payment_method: method.id },
      });
      return stripe.subscriptions.create({
        customer: customer.id,
        items: [{ price }],
        metadata: { [TAG_KEY]: tag, firebaseUid: `user_${tag}` },
      });
    }

    beforeAll(async () => {
      stripe = new Stripe(key ?? '', { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 3 });
      const flow = await startFlow(key ?? '', EVENTS);
      stopFlow = flow.stop;
      const real = createStripeSubscriptionSource(key);
      const handler = createWebhookHandler({
        endpointSecret: flow.secret,
        store: createMemoryEventStore(),
        handlers: createSubscriptionHandlers({
          erased: false,
          // the gate holds ONE fetch that still sees the subscription active, after the fetch and before the write
          source: {
            retrieve: async (id) => {
              const snapshot = await real.retrieve(id);
              if (gate.armed && snapshot?.status === 'active') {
                gate.armed = false;
                gate.signal();
                await gate.released;
              }
              return snapshot;
            },
          },
          store: createFirestoreSubscriptionStore(emulatorDb(), { collection }),
        }),
      });
      deliver = handler;
      flow.useHandler(async (request) => {
        received.push(request);
        gate.active += 1;
        try {
          return await handler(request);
        } finally {
          gate.active -= 1;
        }
      });
      const product = await stripe.products.create({
        name: `Kit test ${tag}`,
        metadata: { [TAG_KEY]: tag },
      });
      cleanup.add('archive product', () =>
        ifOwned(stripe.products, product.id, (one) =>
          stripe.products.update(one, { active: false }),
        ),
      );
      const created = await stripe.prices.create({
        product: product.id,
        currency: 'gbp',
        unit_amount: 1000,
        recurring: { interval: 'month' },
        metadata: { [TAG_KEY]: tag },
      });
      cleanup.add('archive price', () =>
        ifOwned(stripe.prices, created.id, (one) => stripe.prices.update(one, { active: false })),
      );
      price = created.id;
    }, 120_000);

    afterAll(async () => {
      await stopFlow();
      await cleanup.run();
    }, 120_000);

    it('answers a second delivery of the same event as a duplicate and leaves the stored state as it was', async () => {
      const sub = await subscribe();
      await doc(sub.id, (d) => d['status'] === 'active', 'the active subscription');
      // Both events of the new subscription write it, each with its own fetch time, so the state to compare with is read only after both.
      await waitFor(
        () => {
          const types = new Set(received.map(typeOf));
          return Promise.resolve(
            types.has('customer.subscription.created') && types.has('invoice.paid')
              ? true
              : undefined,
          );
        },
        'both events of the new subscription',
        60_000,
      );
      await idle();
      const before = (await emulatorDb().collection(collection).doc(sub.id).get()).data();
      expect(before, 'the stored subscription is active').toMatchObject({ status: 'active' });
      const first = received.find((r) => typeOf(r) === 'customer.subscription.created');
      expect(first, 'the created event was delivered').toBeDefined();
      const again = await deliver(first as WebhookRequest);
      expect(again.status).toBe(200);
      expect(again.body).toMatchObject({ received: true, duplicate: true });
      const after = (await emulatorDb().collection(collection).doc(sub.id).get()).data();
      expect(after, 'a duplicate changes nothing').toEqual(before);
    }, 120_000);

    it('keeps a cancellation when an event whose fetch saw the subscription active is written after it', async () => {
      // Order, on purpose: (1) the handler of an early event fetches the subscription while it is ACTIVE and is held before it writes; (2) the subscription
      // is canceled and the canceled state is stored; (3) the held handler is released and writes its older observation, which must be refused.
      gate.arm();
      const sub = await subscribe();
      await gate.held;
      await stripe.subscriptions.cancel(await owned(stripe.subscriptions, sub.id));
      await doc(sub.id, (d) => d['status'] === 'canceled', 'the canceled subscription');
      gate.release();
      await idle();
      const stored = (await emulatorDb().collection(collection).doc(sub.id).get()).data();
      expect(stored, 'the older active observation did not revive it').toMatchObject({
        status: 'canceled',
      });
    }, 180_000);
  },
);
