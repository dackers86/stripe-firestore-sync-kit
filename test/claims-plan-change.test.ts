import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createSubscriptionClaims } from '../src/claims/subscription-claims.js';
import type { ClaimsAuth } from '../src/claims/types.js';
import { createMemorySubscriptionStore } from '../src/subscriptions/memory-store.js';
import {
  createSubscriptionSource,
  type RetrievedSubscription,
} from '../src/subscriptions/stripe-source.js';
import { createSubscriptionHandlers } from '../src/subscriptions/sync.js';
import { createWebhookHandler } from '../src/webhook/handler.js';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { FAKE_SECRET, header } from './support/sign.js';

const NOW_MS = Date.parse('2026-11-26T12:00:00Z');

/** A synthetic plan change: the subscription before it, and the event Stripe's shape would carry after it. */
const FIXTURE = JSON.parse(
  readFileSync(
    new URL('./fixtures/synthetic/subscription-plan-change.json', import.meta.url),
    'utf8',
  ),
) as {
  synthetic: string;
  before: RetrievedSubscription;
  event: { id: string; type: string; data: { object: RetrievedSubscription } };
};
const AFTER = FIXTURE.event.data.object;

function setup(plans: Record<string, string>) {
  /** What Stripe answers when the sync fetches the subscription. */
  const stripe = { now: FIXTURE.before };
  const store = createMemorySubscriptionStore();
  const upsert = vi.spyOn(store, 'upsert');
  let claims: Record<string, unknown> | null = { admin: true };
  const auth = {
    getUser: () => Promise.resolve({ customClaims: claims ?? undefined }),
    setCustomUserClaims: vi.fn((_uid: string, next: Record<string, unknown> | null) => {
      claims = next;
      return Promise.resolve();
    }),
  } satisfies ClaimsAuth;
  const clock = { ms: NOW_MS };
  const handle = createWebhookHandler({
    endpointSecret: FAKE_SECRET,
    store: createMemoryEventStore(),
    now: () => clock.ms,
    handlers: createSubscriptionHandlers({
      erased: false,
      source: createSubscriptionSource({
        subscriptions: { retrieve: () => Promise.resolve(stripe.now) },
      }),
      store,
      now: () => (clock.ms += 1),
      afterWrite: createSubscriptionClaims({ auth, subscriptions: store, plans }),
    }),
  });
  const deliver = (id: string) => {
    const rawBody = JSON.stringify({ ...FIXTURE.event, id });
    return handle({
      method: 'POST',
      headers: { 'stripe-signature': header(FAKE_SECRET, Math.floor(clock.ms / 1000), rawBody) },
      rawBody,
    });
  };
  return { stripe, auth, upsert, deliver, claims: () => claims };
}

const PLANS = { price_test_basic: 'basic', price_test_pro: 'pro' };

describe('a plan change moves the custom claim to the new plan', () => {
  it('is a synthetic fixture whose subscription moves from one price to another', () => {
    expect(FIXTURE.synthetic).toContain('made up');
    expect(FIXTURE.before.items.data[0]?.price?.id).toBe('price_test_basic');
    expect(AFTER.items.data[0]?.price?.id).toBe('price_test_pro');
    expect(AFTER.id).toBe(FIXTURE.before.id);
  });

  it('replaces the old plan name with the new one and keeps the other claims', async () => {
    const t = setup(PLANS);
    await t.deliver('evt_test_synthetic_first');
    expect(t.claims()).toEqual({ admin: true, subscription: 'basic' });
    t.stripe.now = AFTER;
    const response = await t.deliver(FIXTURE.event.id);
    expect(response.body).toEqual({ received: true, outcome: 'applied' });
    expect(t.claims()).toEqual({ admin: true, subscription: 'pro' });
    expect(t.auth.setCustomUserClaims).toHaveBeenCalledTimes(2);
  });

  it('writes nothing for a repeat delivery of the same event', async () => {
    const t = setup(PLANS);
    await t.deliver('evt_test_synthetic_first');
    t.stripe.now = AFTER;
    await t.deliver(FIXTURE.event.id);
    const repeat = await t.deliver(FIXTURE.event.id);
    expect(repeat.body).toEqual({ received: true, duplicate: true });
    expect(t.upsert).toHaveBeenCalledTimes(2);
    expect(t.auth.setCustomUserClaims).toHaveBeenCalledTimes(2);
  });

  it('writes no claim for another event that reports the same new plan', async () => {
    const t = setup(PLANS);
    t.stripe.now = AFTER;
    await t.deliver(FIXTURE.event.id);
    await t.deliver('evt_test_synthetic_again');
    expect(t.auth.setCustomUserClaims).toHaveBeenCalledTimes(1);
  });

  it('holds true when the new price has no plan name', async () => {
    const t = setup({ price_test_basic: 'basic' });
    await t.deliver('evt_test_synthetic_first');
    t.stripe.now = AFTER;
    await t.deliver(FIXTURE.event.id);
    expect(t.claims()).toEqual({ admin: true, subscription: true });
  });
});
