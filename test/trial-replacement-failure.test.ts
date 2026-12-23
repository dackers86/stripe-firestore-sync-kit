import { describe, expect, it } from 'vitest';
import { createCheckoutSession } from '../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createMemoryTrialStore } from '../src/checkout/memory-trial-store.js';
import { createFakeStripe } from './support/fake-stripe.js';

const UID = 'uid-fake-001';
const PRICE = 'price_sub1';
const OK = 'https://app.example/ok';
const OTHER = 'https://app.example/other';
const NO = 'https://app.example/no';

/** A checkout with a 7 day trial, and a switch that makes one kind of Stripe call fail while it is on. */
function setup() {
  let time = Date.parse('2026-12-01T12:00:00Z');
  const failing = { call: undefined as string | undefined };
  const fake = createFakeStripe({
    clock: () => time,
    pause: (call) =>
      call === failing.call ? Promise.reject(new Error('down')) : Promise.resolve(),
  });
  const checkout = createCheckoutSession({
    stripe: fake.client,
    store: createMemoryCustomerStore(),
    trials: createMemoryTrialStore(),
    prices: { [PRICE]: 'subscription' },
    options: { [PRICE]: { trialDays: 7 } },
    successUrls: [OK, OTHER],
    cancelUrls: [NO],
    now: () => time,
    sleep: () => Promise.resolve(),
  });
  const buy = (successUrl?: string) =>
    checkout({ uid: UID, priceId: PRICE, ...(successUrl === undefined ? {} : { successUrl }) });
  const later = (ms: number) => {
    time += ms;
  };
  return { fake, failing, buy, later };
}

describe('a failed Stripe call while a session with the trial is replaced', () => {
  it('keeps the trial mark on the old session when it could not be expired', async () => {
    const t = setup();
    await t.buy();
    t.later(61_000);
    t.failing.call = 'sessions.expire';
    expect(await t.buy(OTHER)).toEqual({ ok: false, code: 'upstream_error' });
    // the old session is still open and still gives the trial back when it expires
    expect(t.fake.sessions.map((s) => s.status)).toEqual(['open']);
    expect(t.fake.sessions[0]?.metadata['trialPriceId']).toBe(PRICE);
  });

  it('gives the trial back when the replacement could not be made', async () => {
    const t = setup();
    await t.buy();
    t.later(61_000);
    t.failing.call = 'sessions.create';
    expect(await t.buy(OTHER)).toEqual({ ok: false, code: 'upstream_error' });
    expect(t.fake.sessions.map((s) => s.status)).toEqual(['expired']);
    // the user can still get the trial
    t.failing.call = undefined;
    t.later(61_000);
    expect(await t.buy(OTHER)).toMatchObject({ ok: true });
    expect(t.fake.sessionCalls.at(-1)?.subscription_data?.trial_period_days).toBe(7);
  });
});
