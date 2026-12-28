import { describe, expect, it } from 'vitest';
import { createFirestoreSubscriptionStore } from '../../src/subscriptions/firestore-store.js';
import { createSubscriptionHandlers } from '../../src/subscriptions/sync.js';
import type { SubscriptionSnapshot, SubscriptionSource } from '../../src/subscriptions/types.js';
import { createFirestoreEventStore } from '../../src/webhook/firestore-store.js';
import { createWebhookHandler } from '../../src/webhook/handler.js';
import { golden, signedRequest, withId, type GoldenEvent } from '../support/golden.js';
import { FAKE_SECRET } from '../support/sign.js';
import { emulatorDb, uniqueCollection } from './support.js';

const NOW_MS = Date.parse('2026-11-19T12:00:00Z');
const NOW_S = Math.floor(NOW_MS / 1000);

const STATE = (status: string): SubscriptionSnapshot => ({
  id: 'sub_test_0001',
  customerId: 'cus_test_0001',
  uid: 'user_test_1',
  status,
  priceIds: ['price_test_0001'],
  currentPeriodEnd: 1_801_292_000,
  cancelAtPeriodEnd: false,
  livemode: false,
});

/** Each lifecycle event and the state Stripe is in right after it happened. */
const LIFECYCLE = [
  ['customer.subscription.created', 'active'],
  ['customer.subscription.updated', 'past_due'],
  ['customer.subscription.paused', 'paused'],
  ['customer.subscription.resumed', 'active'],
  ['customer.subscription.deleted', 'canceled'],
] as const;

/** The whole path on the emulator with the real handlers: signed delivery, webhook handler, Firestore event record, fetch from a fake Stripe, Firestore subscription document. */
function rig(
  source: (callNumber: number) => Promise<SubscriptionSnapshot | null>,
  clock?: () => number,
) {
  const db = emulatorDb();
  const events = uniqueCollection('golden_events');
  const subs = uniqueCollection('golden_subs');
  let calls = 0;
  const fake: SubscriptionSource = {
    retrieve: () => {
      calls += 1;
      return source(calls);
    },
  };
  let tick = 1000;
  const handle = createWebhookHandler({
    endpointSecret: FAKE_SECRET,
    store: createFirestoreEventStore(db, { collection: events }),
    now: () => NOW_MS,
    handlers: createSubscriptionHandlers({
      erased: false,
      source: fake,
      store: createFirestoreSubscriptionStore(db, { collection: subs }),
      now: clock ?? (() => (tick += 1)),
    }),
  });
  return {
    deliver: (event: GoldenEvent) => handle(signedRequest(event, NOW_S)),
    send: (request: Parameters<typeof handle>[0]) => handle(request),
    calls: () => calls,
    stored: async () => (await db.collection(subs).doc('sub_test_0001').get()).data(),
    recorded: async () => (await db.collection(events).get()).size,
    isRecorded: async (id: string) => (await db.collection(events).doc(id).get()).exists,
  };
}

/** How many delivery orders are replayed at the same time. */
const ORDERS_AT_ONCE = 12;

const permutations = <T>(items: readonly T[]): T[][] =>
  items.length <= 1
    ? [[...items]]
    : items.flatMap((item, i) =>
        permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]),
      );

describe('golden events replayed on the Firestore emulator', () => {
  it('in order: the stored state follows Stripe step by step and ends canceled', async () => {
    let stripe = 'active';
    const r = rig(() => Promise.resolve(STATE(stripe)));
    for (const [type, state] of LIFECYCLE) {
      stripe = state;
      expect((await r.deliver(golden(type))).status).toBe(200);
      expect((await r.stored())?.['status']).toBe(state);
    }
    expect(await r.recorded()).toBe(LIFECYCLE.length);
    expect((await r.stored())?.['uid']).toBe('user_test_1');
  });

  it('in every one of the 120 delivery orders the stored state ends right (Stripe is in its final state when each is handled)', async () => {
    // Each order has its own collections, so the orders are replayed in groups at the same time: one after the other they take about as long as the time limit.
    const orders = permutations(LIFECYCLE.map(([type]) => type));
    const replay = async (order: readonly (typeof LIFECYCLE)[number][0][]) => {
      const r = rig(() => Promise.resolve(STATE('canceled')));
      for (const type of order) expect((await r.deliver(golden(type))).status).toBe(200);
      const stored = await r.stored();
      expect(stored?.['status'], order.join(' > ')).toBe('canceled');
      expect(stored?.['uid']).toBe('user_test_1');
      expect(await r.recorded()).toBe(LIFECYCLE.length);
    };
    expect(orders).toHaveLength(120);
    for (let from = 0; from < orders.length; from += ORDERS_AT_ONCE) {
      await Promise.all(orders.slice(from, from + ORDERS_AT_ONCE).map(replay));
    }
  });

  it('two related events in reversed order: the update that arrives after the cancellation does not undo it', async () => {
    let stripe = 'canceled';
    const r = rig(() => Promise.resolve(STATE(stripe)));
    await r.deliver(golden('customer.subscription.deleted'));
    stripe = 'active'; // a stale read still shows the old state
    expect((await r.deliver(golden('customer.subscription.updated'))).status).toBe(200);
    expect((await r.stored())?.['status']).toBe('canceled');
    expect(await r.recorded()).toBe(2);
  });

  it('a missing intermediate event: created then deleted only, and the state is the final one', async () => {
    let stripe = 'active';
    const r = rig(() => Promise.resolve(STATE(stripe)));
    await r.deliver(golden('customer.subscription.created'));
    stripe = 'canceled';
    await r.deliver(golden('customer.subscription.deleted'));
    expect((await r.stored())?.['status']).toBe('canceled');
    expect(await r.recorded()).toBe(2);
  });

  it('a late event after a newer state: the older fetch finishes last and does not overwrite', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let aStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      aStarted = resolve;
    });
    const times = [1000, 2000];
    const r = rig(
      async (n) => {
        if (n === 1) {
          aStarted();
          await gate;
          return STATE('past_due'); // the older read, finishing after the newer one was stored
        }
        return STATE('active');
      },
      () => times.shift() ?? 9999,
    );
    const late = r.deliver(golden('customer.subscription.updated'));
    await started;
    expect(
      (await r.deliver(withId(golden('customer.subscription.resumed'), 'evt_test_newer'))).status,
    ).toBe(200);
    expect((await r.stored())?.['status']).toBe('active');
    release();
    expect((await late).status).toBe(200);
    expect((await r.stored())?.['status']).toBe('active');
    expect(await r.recorded()).toBe(2);
  });

  it('duplicate delivery: the second is answered as a duplicate, changes nothing and does not fetch again', async () => {
    const r = rig(() => Promise.resolve(STATE('past_due')));
    expect((await r.deliver(golden('customer.subscription.updated'))).status).toBe(200);
    const again = await r.deliver(golden('customer.subscription.updated'));
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ duplicate: true });
    expect(r.calls()).toBe(1);
    expect((await r.stored())?.['status']).toBe('past_due');
    expect(await r.recorded()).toBe(1);
  });

  it('customer.subscription.trial_will_end stores exactly the trial state Stripe has, not what the event body says', async () => {
    const trialing = { ...STATE('trialing'), trialEnd: 1_801_000_000, created: 1_798_700_000 };
    const r = rig(() => Promise.resolve(trialing));
    expect((await r.deliver(golden('customer.subscription.trial_will_end'))).status).toBe(200);
    const stored = await r.stored();
    expect(stored).toMatchObject({
      uid: 'user_test_1',
      customerId: 'cus_test_0001',
      status: 'trialing',
      priceIds: ['price_test_0001'],
      cancelAtPeriodEnd: false,
    });
    expect((stored?.['trialEnd'] as { toDate(): Date }).toDate()).toEqual(
      new Date(1_801_000_000 * 1000),
    );
    expect((stored?.['currentPeriodEnd'] as { toDate(): Date }).toDate()).toEqual(
      new Date(1_801_292_000 * 1000),
    );
    expect(r.calls()).toBe(1);
    expect(await r.recorded()).toBe(1);

    // The body of the event says the subscription is trialing; Stripe now says the trial is over and the subscription is active.
    const later = rig(() => Promise.resolve({ ...trialing, status: 'active' }));
    await later.deliver(golden('customer.subscription.trial_will_end'));
    expect((await later.stored())?.['status']).toBe('active');
  });

  it('customer.subscription.trial_will_end arriving after the cancellation, with a stale read, does not revive the subscription', async () => {
    let stripe = STATE('canceled');
    const r = rig(() => Promise.resolve(stripe));
    await r.deliver(golden('customer.subscription.deleted'));
    stripe = { ...STATE('trialing'), trialEnd: 1_801_000_000 };
    expect((await r.deliver(golden('customer.subscription.trial_will_end'))).status).toBe(200);
    expect((await r.stored())?.['status']).toBe('canceled');
    expect(await r.recorded()).toBe(2);
  });

  it.each([
    'customer.subscription.pending_update_applied',
    'customer.subscription.pending_update_expired',
  ])('%s writes the fetched state once, and a repeat delivery changes nothing', async (type) => {
    const r = rig(() => Promise.resolve(STATE('active')));
    const event = golden(type);
    expect((await r.deliver(event)).status).toBe(200);
    const once = await r.stored();
    expect(once).toMatchObject({ uid: 'user_test_1', status: 'active' });
    await r.deliver(event);
    expect(await r.stored()).toEqual(once);
    expect(r.calls()).toBe(1);
    expect(await r.recorded()).toBe(1);
  });

  it('invoice events find the subscription under parent and write the fetched state', async () => {
    let stripe = 'past_due';
    const r = rig(() => Promise.resolve(STATE(stripe)));
    await r.deliver(golden('invoice.payment_failed'));
    expect((await r.stored())?.['status']).toBe('past_due');
    stripe = 'active';
    await r.deliver(golden('invoice.paid'));
    expect((await r.stored())?.['status']).toBe('active');
    expect(await r.recorded()).toBe(2);
  });

  it('bad signatures: a wrong secret, a tampered body and an old signing time are refused with nothing fetched, written or recorded', async () => {
    const r = rig(() => Promise.resolve(STATE('active')));
    const event = golden('customer.subscription.created');
    const good = signedRequest(event, NOW_S);
    for (const request of [
      signedRequest(event, NOW_S, `${FAKE_SECRET}x`),
      { ...good, rawBody: event.body.replace('user_test_1', 'user_test_2') },
      signedRequest(event, NOW_S - 100_000),
      { ...good, headers: {} },
    ]) {
      expect((await r.send(request)).status).toBe(400);
    }
    expect(r.calls()).toBe(0);
    expect(await r.stored()).toBeUndefined();
    expect(await r.recorded()).toBe(0);
    expect((await r.send(good)).status).toBe(200);
    expect(await r.isRecorded(event.id)).toBe(true);
  });
});
