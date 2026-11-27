import { describe, expect, it } from 'vitest';
import { createMemorySubscriptionStore } from '../src/subscriptions/memory-store.js';
import { createSubscriptionHandlers } from '../src/subscriptions/sync.js';
import type { SubscriptionSnapshot, SubscriptionWritten } from '../src/subscriptions/types.js';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { createWebhookHandler } from '../src/webhook/handler.js';
import { FAKE_SECRET, eventBody, header } from './support/sign.js';

const NOW_MS = Date.parse('2026-11-20T12:00:00Z');
const snapshot = (over: Partial<SubscriptionSnapshot> = {}): SubscriptionSnapshot => ({
  id: 'sub_test_0001',
  customerId: 'cus_test_1',
  uid: 'user_1',
  status: 'active',
  priceIds: ['price_test_1'],
  currentPeriodEnd: 1_800_000_000,
  cancelAtPeriodEnd: false,
  livemode: false,
  ...over,
});

function setup(afterWrite?: (s: SubscriptionWritten) => Promise<void>) {
  const state = { answer: snapshot() as SubscriptionSnapshot | null };
  const clock = { ms: NOW_MS };
  const events = createMemoryEventStore();
  const handle = createWebhookHandler({
    endpointSecret: FAKE_SECRET,
    store: events,
    now: () => clock.ms,
    handlers: createSubscriptionHandlers({
      erased: false,
      source: { retrieve: () => Promise.resolve(state.answer) },
      store: createMemorySubscriptionStore(),
      now: () => clock.ms,
      ...(afterWrite === undefined ? {} : { afterWrite }),
    }),
  });
  const deliver = (id: string) => {
    const body = eventBody({
      id,
      type: 'customer.subscription.updated',
      data: { object: { id: 'sub_test_0001' } },
    });
    return handle({
      method: 'POST',
      headers: { 'stripe-signature': header(FAKE_SECRET, Math.floor(clock.ms / 1000), body) },
      rawBody: body,
    });
  };
  return { state, clock, events, deliver };
}

describe('the afterWrite option of the subscription sync', () => {
  it('is called once with the stored subscription and its user id after the state was written', async () => {
    const seen: SubscriptionWritten[] = [];
    const t = setup((s) => {
      seen.push(s);
      return Promise.resolve();
    });
    await t.deliver('evt_test_1');
    expect(seen).toEqual([snapshot()]);
  });

  it('is not called for a skipped older write, a skipped terminal write, no user id, live mode or no subscription', async () => {
    let calls = 0;
    const t = setup(() => {
      calls += 1;
      return Promise.resolve();
    });
    t.state.answer = snapshot({ status: 'canceled' });
    await t.deliver('evt_test_1');
    expect(calls).toBe(1);
    t.state.answer = snapshot({ status: 'active' }); // terminal: a canceled subscription stays canceled
    t.clock.ms += 1000;
    await t.deliver('evt_test_2');
    t.clock.ms -= 5000; // an older fetch
    await t.deliver('evt_test_3');
    t.state.answer = snapshot({ uid: undefined });
    await t.deliver('evt_test_4');
    t.state.answer = snapshot({ livemode: true });
    await t.deliver('evt_test_5');
    t.state.answer = null;
    await t.deliver('evt_test_6');
    expect(calls).toBe(1);
  });

  it('makes the webhook answer 500 and record nothing when it fails, so the event is delivered again', async () => {
    let fail = true;
    const t = setup(() => (fail ? Promise.reject(new Error('down')) : Promise.resolve()));
    expect((await t.deliver('evt_test_1')).status).toBe(500);
    expect(t.events.size()).toBe(0);
    fail = false;
    expect((await t.deliver('evt_test_1')).status).toBe(200);
  });

  it('changes nothing when it is not given', async () => {
    const t = setup();
    expect((await t.deliver('evt_test_1')).body).toEqual({ received: true, outcome: 'applied' });
  });
});
