import { describe, expect, it } from 'vitest';
import { createCheckoutSession, type CheckoutConfigInput } from '../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createMemoryTrialStore } from '../src/checkout/memory-trial-store.js';
import { createFakeStripe, type FakeStripeOptions } from './support/fake-stripe.js';

const UID = 'uid-fake-001';
const PRICE = 'price_sub1';
const OK = 'https://app.example/ok';
const OTHER = 'https://app.example/other';
const NO = 'https://app.example/no';

function setup(options: FakeStripeOptions = {}, over: Partial<CheckoutConfigInput> = {}) {
  let time = Date.parse('2026-11-26T12:00:00Z');
  const fake = createFakeStripe({ clock: () => time, ...options });
  const store = createMemoryCustomerStore();
  const logs: string[] = [];
  const config: CheckoutConfigInput = {
    stripe: fake.client,
    store,
    prices: { [PRICE]: 'subscription', price_sub2: 'subscription', price_once: 'payment' },
    successUrls: [OK, OTHER],
    cancelUrls: [NO],
    now: () => time,
    sleep: () => Promise.resolve(),
    log: (entry) => logs.push(entry.code),
    ...over,
  };
  const checkout = createCheckoutSession(config);
  const buy = (extra: { priceId?: string; successUrl?: string } = {}) =>
    checkout({ uid: UID, priceId: PRICE, ...extra });
  const later = (ms: number) => {
    time += ms;
  };
  return { fake, store, logs, config, buy, later };
}

/** Lets concurrent calls take turns in a different, repeatable order for each seed. */
function shuffled(seed: number): (call: string) => Promise<void> {
  let state = seed;
  return async () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    for (let i = (state >> 16) % 7; i > 0; i -= 1) await Promise.resolve();
  };
}

const urlOf = (result: { ok: boolean; url?: string }): string => result.url ?? '';

describe('one payable Checkout session per user and subscription price', () => {
  it('gives the same session again, also after any wait while it is open', async () => {
    const t = setup();
    const first = await t.buy();
    for (const wait of [1_000, 11 * 60_000, 20 * 3_600_000]) {
      t.later(wait);
      expect(await t.buy()).toEqual(first);
    }
    expect(t.fake.sessions).toHaveLength(1);
    expect(t.logs).toContain('session_reused');
  });

  it('refuses to replace a session made a moment ago, then expires and replaces it', async () => {
    const t = setup();
    const first = await t.buy();
    expect(await t.buy({ successUrl: OTHER })).toEqual({ ok: false, code: 'session_conflict' });
    expect(t.fake.expireCalls).toEqual([]);
    t.later(61_000);
    const second = await t.buy({ successUrl: OTHER });
    expect(urlOf(second)).not.toBe(urlOf(first));
    expect(t.fake.sessions.map((s) => s.status)).toEqual(['expired', 'open']);
    expect(urlOf(second)).toBe(t.fake.open()[0]?.url);
  });

  it('moves the trial to the replacement, and the old session no longer gives it back', async () => {
    const t = setup(
      {},
      { options: { [PRICE]: { trialDays: 7 } }, trials: createMemoryTrialStore() },
    );
    await t.buy();
    t.later(61_000);
    await t.buy({ successUrl: OTHER });
    const [old, next] = t.fake.sessions;
    expect(old?.metadata['trialPriceId'] ?? '').toBe('');
    expect(next?.metadata['trialPriceId']).toBe(PRICE);
    expect(t.fake.sessionCalls[1]?.subscription_data?.trial_period_days).toBe(7);
    // the replacement carries the id of the claim, so it alone can give the claim back
    expect(old?.metadata['trialClaimId']).toMatch(/./);
    expect(next?.metadata['trialClaimId']).toBe(old?.metadata['trialClaimId']);
  });

  it('hands out nothing while a second open session is new, then keeps only the matching one', async () => {
    const t = setup();
    const first = await t.buy();
    t.later(61_000);
    // a second session of the price, as a call that races another can leave it for a moment
    const [sent] = t.fake.sessionCalls;
    if (sent === undefined) throw new Error('no call');
    await t.fake.client.checkout.sessions.create({
      ...sent,
      metadata: { ...sent.metadata, kitRequest: 'another request' },
    });
    for (const successUrl of [OK, OTHER]) {
      expect(await t.buy({ successUrl })).toEqual({ ok: false, code: 'session_conflict' });
    }
    expect(t.fake.expireCalls).toEqual([]);
    t.later(61_000);
    expect(await t.buy()).toEqual(first);
    expect(t.fake.sessions.map((s) => s.status)).toEqual(['open', 'expired']);
  });

  it('answers already_subscribed when the open session is paid while it is being replaced', async () => {
    const t = setup({
      pause: (call) => {
        if (call === 'sessions.expire') t.fake.pay('cs_test_fake1');
        return Promise.resolve();
      },
    });
    await t.buy();
    t.later(61_000);
    expect(await t.buy({ successUrl: OTHER })).toEqual({ ok: false, code: 'already_subscribed' });
    expect(t.fake.sessions).toHaveLength(1);
  });

  it('refuses a client that cannot list and expire sessions, unless it sells no subscription', () => {
    const { client } = createFakeStripe();
    const create = () => client.checkout.sessions.create({} as never);
    const partial = { ...client, checkout: { sessions: { create } } } as never;
    const base = {
      stripe: partial,
      store: createMemoryCustomerStore(),
      successUrls: [OK],
      cancelUrls: [NO],
    };
    expect(() => createCheckoutSession({ ...base, prices: { [PRICE]: 'subscription' } })).toThrow(
      'checkout.sessions.list',
    );
    expect(() =>
      createCheckoutSession({ ...base, prices: { price_once: 'payment' } }),
    ).not.toThrow();
  });

  it('expires the open session and makes a new one when the terms of the server changed', async () => {
    const t = setup();
    await t.buy();
    t.later(61_000);
    const changed = createCheckoutSession({ ...t.config, quantities: { [PRICE]: 3 } });
    const second = await changed({ uid: UID, priceId: PRICE });
    expect(second.ok).toBe(true);
    expect(t.fake.sessions.map((s) => s.status)).toEqual(['expired', 'open']);
    expect(urlOf(second)).toBe(t.fake.open()[0]?.url);
  });

  it('makes a new session once the old one has expired', async () => {
    const t = setup();
    await t.buy();
    await t.fake.client.checkout.sessions.expire('cs_test_fake1');
    const again = await t.buy();
    expect(urlOf(again)).toBe(t.fake.sessions[1]?.url);
    expect(t.fake.open()).toHaveLength(1);
  });

  it('refuses a second session after the first was paid, also while the payment is processed', async () => {
    for (const status of ['active', 'incomplete']) {
      const t = setup();
      await t.buy();
      expect(t.fake.pay('cs_test_fake1', status)).toBe(true);
      t.later(3_600_000);
      expect(await t.buy(), status).toEqual({ ok: false, code: 'already_subscribed', status });
      expect(t.fake.sessions).toHaveLength(1);
    }
  });

  it('keeps prices apart, and leaves one-off payments as they were', async () => {
    const t = setup();
    await t.buy();
    await t.buy({ priceId: 'price_sub2' });
    await t.buy({ priceId: 'price_once' });
    await t.buy({ priceId: 'price_once' });
    expect(t.fake.open()).toHaveLength(4);
    expect(t.fake.expireCalls).toEqual([]);
  });

  it('does not touch a session that the kit did not make for the price', async () => {
    const t = setup();
    await t.buy({ priceId: 'price_once' });
    await t.buy();
    expect(t.fake.expireCalls).toEqual([]);
  });

  it.each([
    ['listing the sessions fails', { failList: new Error('down') }],
    ['creating fails', { failSession: new Error('down') }],
  ])('answers upstream_error and hands out no url when %s', async (_name, options) => {
    const t = setup(options);
    await t.buy({ priceId: 'price_once' }).catch(() => undefined);
    await t.store.putIfAbsent(UID, 'cus_fake1');
    expect(await t.buy()).toEqual({ ok: false, code: 'upstream_error' });
  });

  /** A client whose first create answers with a failure after `meanwhile`, as when the answer is lost on the way. */
  const losingTheAnswer = (meanwhile: (id: string) => void) => {
    const t = setup();
    let lost = false;
    const stripe: CheckoutConfigInput['stripe'] = {
      ...t.fake.client,
      checkout: {
        sessions: {
          ...t.fake.client.checkout.sessions,
          create: async (params, options) => {
            const made = await t.fake.client.checkout.sessions.create(params, options);
            if (lost) return made;
            lost = true;
            meanwhile(made.id);
            throw new Error('the answer was lost');
          },
        },
      },
    };
    const checkout = createCheckoutSession({ ...t.config, stripe });
    return { ...t, buy: () => checkout({ uid: UID, priceId: PRICE }) };
  };

  it('hands out the session that was made although the answer of the create was lost', async () => {
    const t = losingTheAnswer(() => undefined);
    const result = await t.buy();
    expect(urlOf(result)).toBe(t.fake.open()[0]?.url);
    expect(t.fake.sessions).toHaveLength(1);
  });

  it('refuses when that session was already paid', async () => {
    const t = losingTheAnswer((id) => t.fake.pay(id));
    expect(await t.buy()).toEqual({ ok: false, code: 'already_subscribed', status: 'active' });
  });

  it('hands out nothing when that session is gone', async () => {
    const t = losingTheAnswer((id) => {
      void t.fake.client.checkout.sessions.expire(id);
    });
    expect(await t.buy()).toEqual({ ok: false, code: 'upstream_error' });
  });

  it('does not hand out a session that the list does not show, and expires it', async () => {
    const t = setup();
    const stripe: CheckoutConfigInput['stripe'] = {
      ...t.fake.client,
      checkout: {
        sessions: { ...t.fake.client.checkout.sessions, list: () => Promise.resolve([]) },
      },
    };
    const checkout = createCheckoutSession({ ...t.config, stripe });
    expect(await checkout({ uid: UID, priceId: PRICE })).toEqual({
      ok: false,
      code: 'upstream_error',
    });
    expect(t.fake.open()).toEqual([]);
  });

  it('hands out no url when a stale session cannot be expired', async () => {
    const t = setup({ failExpire: new Error('down') });
    await t.buy();
    t.later(61_000);
    const changed = createCheckoutSession({ ...t.config, quantities: { [PRICE]: 3 } });
    expect(await changed({ uid: UID, priceId: PRICE })).toEqual({
      ok: false,
      code: 'upstream_error',
    });
    expect(t.fake.sessions).toHaveLength(1);
  });
});

describe('a read that fails after the session was made', () => {
  /** A client whose second list of sessions (the read after creating) fails, once. */
  const failingSecondRead = (t: ReturnType<typeof setup>) => {
    let reads = 0;
    const stripe: CheckoutConfigInput['stripe'] = {
      ...t.fake.client,
      checkout: {
        sessions: {
          ...t.fake.client.checkout.sessions,
          list: (params) => {
            reads += 1;
            return reads === 2
              ? Promise.reject(new Error('down'))
              : t.fake.client.checkout.sessions.list(params);
          },
        },
      },
    };
    return createCheckoutSession({ ...t.config, stripe });
  };

  it('hands out nothing and leaves the session, which the next call finds and gives out', async () => {
    const t = setup();
    await t.store.putIfAbsent(UID, 'cus_fake1');
    const checkout = failingSecondRead(t);
    const call = () => checkout({ uid: UID, priceId: PRICE });
    // the first call reads before creating (1) and after (2)
    expect(await call()).toEqual({ ok: false, code: 'upstream_error' });
    expect(t.fake.expireCalls).toEqual([]);
    expect(urlOf(await call())).toBe(t.fake.open()[0]?.url);
    expect(t.fake.sessions).toHaveLength(1);
  });

  it('does not take the url away from a call that shares the session', async () => {
    const t = setup();
    await t.fake.client.checkout.sessions.list({ customer: 'cus_fake1' });
    const first = await t.buy();
    const checkout = failingSecondRead(t);
    await checkout({ uid: UID, priceId: PRICE });
    expect(urlOf(first)).toBe(t.fake.open()[0]?.url);
  });
});

describe('a clock of the app that is wrong', () => {
  for (const skew of [-86_400_000, -3_600_000, -90_000, 90_000, 3_600_000, 86_400_000]) {
    it(`${String(skew / 1000)} s from Stripe's: never two payable sessions`, async () => {
      for (let seed = 1; seed <= 60; seed += 1) {
        const stripeTime = Date.parse('2026-11-26T12:00:00Z');
        const t = setup(
          { pause: shuffled(seed), clock: () => stripeTime },
          { now: () => stripeTime + skew },
        );
        await t.store.putIfAbsent(UID, 'cus_fake1');
        const first = t.buy();
        for (let i = seed % 19; i > 0; i -= 1) await Promise.resolve();
        const results = [
          ...(await Promise.all([first, t.buy({ successUrl: OTHER }), t.buy()])),
          await t.buy({ successUrl: OTHER }),
          await t.buy(),
        ];
        expect(t.fake.open().length, String(seed)).toBeLessThanOrEqual(1);
        let paid = 0;
        for (const result of results) {
          const session = t.fake.sessions.find((s) => s.url === urlOf(result));
          if (session !== undefined && t.fake.pay(session.id)) paid += 1;
        }
        expect(paid, String(seed)).toBeLessThanOrEqual(1);
        expect(t.fake.open().length + paid, String(seed)).toBeLessThanOrEqual(1);
      }
    });
  }

  it('behind Stripe, refuses a changed request for as long as it is behind', async () => {
    const stripeTime = Date.parse('2026-11-26T12:00:00Z');
    const t = setup({ clock: () => stripeTime }, { now: () => stripeTime - 3_600_000 });
    await t.buy();
    expect(await t.buy({ successUrl: OTHER })).toEqual({ ok: false, code: 'session_conflict' });
    expect((await t.buy()).ok).toBe(true);
  });
});

describe('concurrent calls', () => {
  it('send one idempotency key for the same request, so a double tap makes one session', async () => {
    for (let seed = 1; seed <= 40; seed += 1) {
      const t = setup({ pause: shuffled(seed) });
      const results = await Promise.all([t.buy(), t.buy(), t.buy()]);
      expect(t.fake.sessions, String(seed)).toHaveLength(1);
      expect(new Set(results.map(urlOf))).toEqual(new Set([t.fake.sessions[0]?.url]));
    }
  });

  it('end, when their requests differ, with the one winning session or a refusal, never an expired url', async () => {
    let handedOut = 0;
    for (let seed = 1; seed <= 300; seed += 1) {
      const t = setup({ pause: shuffled(seed) });
      await t.store.putIfAbsent(UID, 'cus_fake1');
      const results = await Promise.all([t.buy(), t.buy({ successUrl: OTHER }), t.buy()]);
      const open = t.fake.open();
      expect(open.length, String(seed)).toBeLessThanOrEqual(1);
      for (const result of results) {
        if (result.ok) {
          handedOut += 1;
          expect(result.url, String(seed)).toBe(open[0]?.url);
        } else expect(['session_conflict', 'upstream_error'], String(seed)).toContain(result.code);
      }
    }
    expect(handedOut).toBeGreaterThan(300);
  });

  it('let the buyer pay once only, whichever of the urls they were given is paid first', async () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      const t = setup({ pause: shuffled(seed) });
      const first = t.buy();
      for (let i = seed % 23; i > 0; i -= 1) await Promise.resolve();
      const results = await Promise.all([first, t.buy({ successUrl: OTHER }), t.buy()]);
      let paid = 0;
      for (const result of results) {
        const session = t.fake.sessions.find((s) => s.url === urlOf(result));
        if (session !== undefined && t.fake.pay(session.id)) paid += 1;
      }
      expect(paid, String(seed)).toBeLessThanOrEqual(1);
      expect(t.fake.open().length + paid, String(seed)).toBeLessThanOrEqual(1);
    }
  });

  it('across the edge of the key window still leave one payable session', async () => {
    for (let seed = 1; seed <= 100; seed += 1) {
      const t = setup({ pause: shuffled(seed) });
      const first = t.buy();
      t.later(10 * 60_000);
      const results = await Promise.all([first, t.buy()]);
      const open = t.fake.open();
      expect(open.length, String(seed)).toBe(1);
      for (const result of results) {
        if (result.ok) expect(result.url, String(seed)).toBe(open[0]?.url);
      }
    }
  });

  it('give a double tap on a price with a trial one session, with the trial', async () => {
    for (let seed = 1; seed <= 100; seed += 1) {
      const t = setup(
        { pause: shuffled(seed) },
        { options: { [PRICE]: { trialDays: 7 } }, trials: createMemoryTrialStore() },
      );
      await t.store.putIfAbsent(UID, 'cus_fake1');
      const results = await Promise.all([t.buy(), t.buy()]);
      const open = t.fake.open();
      expect(open.length, String(seed)).toBeLessThanOrEqual(1);
      for (const result of results) {
        if (result.ok) expect(result.url, String(seed)).toBe(open[0]?.url);
      }
    }
  });
});
