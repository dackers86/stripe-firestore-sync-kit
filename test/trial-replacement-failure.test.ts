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
  const failing = {
    call: undefined as string | undefined,
    status: undefined as number | undefined,
  };
  const fake = createFakeStripe({
    clock: () => time,
    pause: (call) =>
      call === failing.call
        ? Promise.reject(Object.assign(new Error('down'), { statusCode: failing.status }))
        : Promise.resolve(),
  });
  const trials = createMemoryTrialStore();
  const checkout = createCheckoutSession({
    stripe: fake.client,
    store: createMemoryCustomerStore(),
    trials,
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
  return { fake, failing, buy, later, trials };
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

  it('gives the trial back when Stripe rejects the replacement', async () => {
    const t = setup();
    await t.buy();
    t.later(61_000);
    t.failing.call = 'sessions.create';
    t.failing.status = 400;
    expect(await t.buy(OTHER)).toEqual({ ok: false, code: 'upstream_rejected' });
    expect(t.fake.sessions.map((s) => s.status)).toEqual(['expired']);
    // the user can still get the trial
    t.failing.call = undefined;
    t.later(61_000);
    expect(await t.buy(OTHER)).toMatchObject({ ok: true });
    expect(t.fake.sessionCalls.at(-1)?.subscription_data?.trial_period_days).toBe(7);
  });

  it('keeps the claim when the create call of the replacement fails unclearly', async () => {
    const t = setup();
    await t.buy();
    t.later(61_000);
    t.failing.call = 'sessions.create';
    expect(await t.buy(OTHER)).toEqual({ ok: false, code: 'upstream_error' });
    expect(await t.trials.claim(UID, PRICE, 'claim_next')).toBe(false);
  });

  it('keeps the claim when the trial mark of the old session could not be cleared', async () => {
    const t = setup();
    await t.buy();
    t.later(61_000);
    t.failing.call = 'sessions.update';
    expect(await t.buy(OTHER)).toEqual({ ok: false, code: 'upstream_error' });
    // the old session is open and still carries the trial mark and the claim: nobody else can take the trial
    expect(t.fake.sessions.map((s) => s.status)).toEqual(['open']);
    expect(t.fake.sessions[0]?.metadata['trialPriceId']).toBe(PRICE);
    expect(await t.trials.claim(UID, PRICE, 'another-claim')).toBe(false);
  });
});
