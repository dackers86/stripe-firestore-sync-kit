import { describe, expect, it } from 'vitest';
import { createWebhookHandler } from '../src/webhook/handler.js';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { createMemorySubscriptionStore } from '../src/subscriptions/memory-store.js';
import { createFirestoreSubscriptionStore } from '../src/subscriptions/firestore-store.js';
import { createSubscriptionHandlers, subscriptionIdOf } from '../src/subscriptions/sync.js';
import { toSnapshot, type RetrievedSubscription } from '../src/subscriptions/stripe-source.js';
import type { SubscriptionSnapshot, SubscriptionStore } from '../src/subscriptions/types.js';
import { createFakeFirestore } from './support/fake-firestore.js';
import { FAKE_SECRET, eventBody, header } from './support/sign.js';

const NOW_MS = Date.parse('2026-11-20T12:00:00Z');
const NOW_S = Math.floor(NOW_MS / 1000);
const TRIAL_END = 1_800_259_200;

const snapshot = (over: Partial<SubscriptionSnapshot> = {}): SubscriptionSnapshot => ({
  id: 'sub_test_0001',
  customerId: 'cus_test_1',
  uid: 'user_1',
  status: 'active',
  priceIds: ['price_test_1'],
  currentPeriodEnd: 1_800_000_000,
  cancelAtPeriodEnd: false,
  trialEnd: null,
  livemode: false,
  ...over,
});

function setup(kind: 'memory' | 'firestore' = 'memory') {
  const state: {
    answer: ReturnType<typeof snapshot>;
    fetched: number;
    /** Runs once, while the next fetch is on its way back with what it already read. */
    during?: () => Promise<unknown>;
  } = { answer: snapshot(), fetched: 0 };
  const clock = { ms: NOW_MS };
  const db = createFakeFirestore();
  const memory = createMemorySubscriptionStore();
  const store: SubscriptionStore =
    kind === 'memory' ? memory : createFirestoreSubscriptionStore(db);
  const handle = createWebhookHandler({
    endpointSecret: FAKE_SECRET,
    store: createMemoryEventStore(),
    now: () => NOW_MS,
    handlers: createSubscriptionHandlers({
      erased: false,
      source: {
        retrieve: async () => {
          state.fetched += 1;
          const seen = state.answer;
          const during = state.during;
          delete state.during;
          await during?.();
          return seen;
        },
      },
      store,
      now: () => clock.ms,
    }),
  });
  const deliver = (id: string, type: string) => {
    const body = eventBody({
      id,
      type,
      data: { object: { id: 'sub_test_0001', object: 'subscription', status: 'x' } },
    });
    return handle({
      method: 'POST',
      headers: { 'stripe-signature': header(FAKE_SECRET, NOW_S, body) },
      rawBody: body,
    });
  };
  const stored = () =>
    kind === 'memory'
      ? memory.get('sub_test_0001')
      : db.docs.get('stripeSubscriptions/sub_test_0001');
  return { state, clock, deliver, stored };
}

describe.each(['memory', 'firestore'] as const)(
  'paused, resumed and trial_will_end with the %s store',
  (kind) => {
    it('records a pause from the fetched state, not from the event body', async () => {
      const t = setup(kind);
      t.state.answer = snapshot({ status: 'paused' });
      const response = await t.deliver('evt_test_p1', 'customer.subscription.paused');
      expect(response.body).toEqual({ received: true, outcome: 'applied' });
      expect(t.stored()).toMatchObject({ status: 'paused' });
    });

    it('records a resume, and a later pause does not need another event to show', async () => {
      const t = setup(kind);
      t.state.answer = snapshot({ status: 'paused' });
      await t.deliver('evt_test_p1', 'customer.subscription.paused');
      t.state.answer = snapshot({ status: 'active' });
      t.clock.ms += 1_000;
      await t.deliver('evt_test_r1', 'customer.subscription.resumed');
      expect(t.stored()).toMatchObject({ status: 'active' });
    });

    it('keeps the newer state when a resume is written while a pause is still being fetched (out of order)', async () => {
      const t = setup(kind);
      await t.deliver('evt_test_u0', 'customer.subscription.updated');
      t.state.answer = snapshot({ status: 'paused' });
      t.state.during = async () => {
        t.state.answer = snapshot({ status: 'active' });
        await t.deliver('evt_test_r1', 'customer.subscription.resumed');
      };
      await t.deliver('evt_test_p1', 'customer.subscription.paused');
      expect(t.stored()).toMatchObject({ status: 'active' });
      expect(t.state.fetched).toBe(4); // the pause fetched again
    });

    it('does not undo a cancellation when a resume arrives late', async () => {
      const t = setup(kind);
      t.state.answer = snapshot({ status: 'canceled' });
      await t.deliver('evt_test_d1', 'customer.subscription.deleted');
      t.state.answer = snapshot({ status: 'active' });
      t.clock.ms += 1_000;
      await t.deliver('evt_test_r1', 'customer.subscription.resumed');
      expect(t.stored()).toMatchObject({ status: 'canceled' });
    });

    it('is repeat-safe: a repeat delivery fetches and writes nothing more', async () => {
      const t = setup(kind);
      t.state.answer = snapshot({ status: 'paused' });
      await t.deliver('evt_test_p1', 'customer.subscription.paused');
      expect((await t.deliver('evt_test_p1', 'customer.subscription.paused')).body).toEqual({
        received: true,
        duplicate: true,
      });
      expect(t.state.fetched).toBe(1);
    });

    it('records the trial end the notice is about, and the event is applied, not skipped', async () => {
      const t = setup(kind);
      t.state.answer = snapshot({ status: 'trialing', trialEnd: TRIAL_END });
      const response = await t.deliver('evt_test_t1', 'customer.subscription.trial_will_end');
      expect(response.body).toEqual({ received: true, outcome: 'applied' });
      const trialEnd = (t.stored() as { trialEnd: unknown }).trialEnd;
      expect(kind === 'memory' ? (trialEnd as Date).getTime() : (trialEnd as Date).getTime()).toBe(
        TRIAL_END * 1000,
      );
      expect(t.stored()).toMatchObject({ status: 'trialing' });
    });

    it('keeps a later trial end over a fetch of the same notice that began before it', async () => {
      const t = setup(kind);
      t.state.answer = snapshot({ status: 'trialing', trialEnd: TRIAL_END });
      t.state.during = async () => {
        t.state.answer = snapshot({ status: 'trialing', trialEnd: TRIAL_END + 86_400 });
        await t.deliver('evt_test_t2', 'customer.subscription.trial_will_end');
      };
      await t.deliver('evt_test_t1', 'customer.subscription.trial_will_end');
      expect((t.stored() as { trialEnd: Date }).trialEnd.getTime()).toBe(
        (TRIAL_END + 86_400) * 1000,
      );
    });

    it('writes a null trial end for a subscription that has none', async () => {
      const t = setup(kind);
      await t.deliver('evt_test_u1', 'customer.subscription.updated');
      expect((t.stored() as { trialEnd: unknown }).trialEnd).toBeNull();
    });
  },
);

describe('the three new event types', () => {
  it('are handlers of the subscription sync and name their subscription from the event object', () => {
    const handlers = createSubscriptionHandlers({
      erased: false,
      source: { retrieve: () => Promise.resolve(null) },
      store: createMemorySubscriptionStore(),
    });
    for (const type of [
      'customer.subscription.paused',
      'customer.subscription.resumed',
      'customer.subscription.trial_will_end',
    ]) {
      expect(typeof (handlers as Record<string, unknown>)[type]).toBe('function');
      expect(
        subscriptionIdOf({
          id: 'evt_x',
          type,
          livemode: false,
          data: { object: { id: 'sub_test_0001' } },
        }),
      ).toBe('sub_test_0001');
    }
  });
});

describe('toSnapshot and the trial end', () => {
  const retrieved = (over: Partial<RetrievedSubscription> = {}): RetrievedSubscription => ({
    id: 'sub_test_1',
    status: 'trialing',
    livemode: false,
    cancel_at_period_end: false,
    metadata: { firebaseUid: 'user_1' },
    customer: 'cus_test_1',
    items: { data: [{ current_period_end: 1_800_000_000, price: { id: 'price_test_1' } }] },
    ...over,
  });
  it('keeps trial_end, and null when Stripe sends none or null', () => {
    expect(toSnapshot(retrieved({ trial_end: TRIAL_END })).trialEnd).toBe(TRIAL_END);
    expect(toSnapshot(retrieved({ trial_end: null })).trialEnd).toBeNull();
    expect(toSnapshot(retrieved()).trialEnd).toBeNull();
  });
});

const PENDING = [
  'customer.subscription.pending_update_applied',
  'customer.subscription.pending_update_expired',
] as const;

describe.each(['memory', 'firestore'] as const)(
  'the pending update events with the %s store',
  (kind) => {
    for (const type of PENDING) {
      it(`${type} writes the state fetched from Stripe, not the event body`, async () => {
        const t = setup(kind);
        t.state.answer = snapshot({ priceIds: ['price_test_2'] });
        const response = await t.deliver('evt_test_u1', type);
        expect(response.body).toEqual({ received: true, outcome: 'applied' });
        expect(t.stored()).toMatchObject({ status: 'active', priceIds: ['price_test_2'] });
      });

      it(`${type} is repeat-safe: a repeat delivery fetches and writes nothing more`, async () => {
        const t = setup(kind);
        await t.deliver('evt_test_u1', type);
        const once = { ...(t.stored() as object) };
        expect((await t.deliver('evt_test_u1', type)).body).toEqual({
          received: true,
          duplicate: true,
        });
        expect(t.state.fetched).toBe(1);
        expect(t.stored()).toEqual(once);
      });

      it(`${type} keeps the newer state when it is overtaken during its fetch (out of order)`, async () => {
        const t = setup(kind);
        t.state.answer = snapshot({ priceIds: ['price_test_1'] });
        t.state.during = async () => {
          t.state.answer = snapshot({ priceIds: ['price_test_2'] });
          await t.deliver('evt_test_new', 'customer.subscription.updated');
        };
        await t.deliver('evt_test_late', type);
        expect(t.stored()).toMatchObject({ priceIds: ['price_test_2'] });
      });

      it(`${type} does not undo a cancellation`, async () => {
        const t = setup(kind);
        t.state.answer = snapshot({ status: 'canceled' });
        await t.deliver('evt_test_d1', 'customer.subscription.deleted');
        t.state.answer = snapshot({ status: 'active' });
        t.clock.ms += 1_000;
        await t.deliver('evt_test_u1', type);
        expect(t.stored()).toMatchObject({ status: 'canceled' });
      });
    }
  },
);
