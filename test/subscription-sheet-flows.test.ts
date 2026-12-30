import { describe, expect, it } from 'vitest';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createMemoryTrialStore } from '../src/checkout/memory-trial-store.js';
import { createSubscriptionSheet } from '../src/payment-sheet/create-subscription-sheet.js';
import { subscriptionIdempotencyKey } from '../src/payment-sheet/subscription-key.js';
import {
  createFakeSubscriptionSheetStripe,
  type FakeSubscriptionSheetOptions,
} from './support/fake-subscription-sheet-stripe.js';
import { NOW, PRICE, UID, setupSheet as setup } from './support/subscription-sheet-setup.js';

describe('createSubscriptionSheet: the same user and price twice', () => {
  it('reuses the incomplete subscription, so no second subscription is made, and answers with a secret read from it', async () => {
    const { fake, sheet, logs, clock } = setup();
    const first = await sheet({ uid: UID, priceId: PRICE });
    clock.ms += 60 * 60 * 1000; // an hour later: outside the idempotency window, so only the reuse can explain one subscription
    const second = await sheet({ uid: UID, priceId: PRICE });
    expect(first).toMatchObject({ ok: true, clientSecret: 'pi_fake_sub_fake1_secret_fake' });
    expect(second).toEqual(first);
    expect(fake.createCalls).toHaveLength(1);
    expect(fake.held).toHaveLength(1);
    expect(fake.retrieveCalls).toEqual(['sub_fake1']);
    expect(logs.map((l) => l.code)).toEqual([
      'subscription_sheet_created',
      'subscription_sheet_reused',
    ]);
  });

  it('makes a new subscription when the incomplete one is gone from Stripe by the time it is read', async () => {
    const { fake, sheet } = setup();
    fake.seed('cus_fake1', PRICE, 'incomplete', 'sub_gone');
    const subscriptions = fake.client.subscriptions as {
      retrieve: (id: string) => Promise<unknown>;
    };
    subscriptions.retrieve = (id: string) => {
      fake.retrieveCalls.push(id);
      return Promise.resolve(null); // the subscription is gone
    };
    expect(await sheet({ uid: UID, priceId: PRICE })).toMatchObject({ ok: true });
    expect(fake.createCalls).toHaveLength(1);
  });

  it('refuses a user who already holds the subscription: active, trialing, past due, unpaid or paused', async () => {
    for (const status of ['active', 'trialing', 'past_due', 'unpaid', 'paused']) {
      const { fake, sheet } = setup();
      fake.seed('cus_fake1', PRICE, status);
      expect(await sheet({ uid: UID, priceId: PRICE }), status).toEqual({
        ok: false,
        code: 'already_subscribed',
      });
      expect(fake.createCalls).toEqual([]);
      expect(fake.keyCalls).toEqual([]);
    }
  });

  it('reuses a trialing subscription whose setup intent is still pending, and refuses one whose payment method is already set', async () => {
    const waiting = setup();
    waiting.fake.seed('cus_fake1', PRICE, 'trialing', 'sub_trial1', 'setup');
    expect(await waiting.sheet({ uid: UID, priceId: PRICE })).toMatchObject({
      ok: true,
      intentType: 'setup',
      clientSecret: 'seti_fake_sub_trial1_secret_fake',
    });
    expect(waiting.fake.createCalls).toEqual([]);
    const done = setup();
    done.fake.seed('cus_fake1', PRICE, 'trialing', 'sub_trial2', 'none'); // the setup intent was confirmed: nothing is pending
    expect(await done.sheet({ uid: UID, priceId: PRICE })).toEqual({
      ok: false,
      code: 'already_subscribed',
    });
    expect(done.fake.createCalls).toEqual([]);
  });

  it('never reuses a subscription that is not this user’s own to this price, and makes a new one', async () => {
    const cases: [string, (held: ReturnType<typeof setup>['fake']['held'][number]) => void][] = [
      ['another user', (h) => (h.subscription = { ...h.subscription, firebaseUid: 'uid-other' })],
      ['no user id', (h) => (h.subscription = { ...h.subscription, firebaseUid: null })],
      [
        'another customer',
        (h) => (h.subscription = { ...h.subscription, customerId: 'cus_other' }),
      ],
      ['another price', (h) => (h.subscription = { ...h.subscription, priceIds: ['price_other'] })],
    ];
    for (const [name, change] of cases) {
      const { fake, sheet } = setup();
      fake.seed('cus_fake1', PRICE, 'incomplete', 'sub_theirs');
      const theirs = fake.held[0];
      if (theirs === undefined) throw new Error('seed failed');
      change(theirs);
      const result = await sheet({ uid: UID, priceId: PRICE });
      expect(result, name).toMatchObject({ ok: true });
      expect(result.ok && result.clientSecret, name).not.toContain('sub_theirs');
      expect(fake.createCalls, name).toHaveLength(1);
    }
  });

  it('refuses to answer with a created subscription that is not this user’s own to this price', async () => {
    for (const created of [
      { firebaseUid: 'uid-other' },
      { customerId: 'cus_other' },
      { priceIds: ['price_other'] },
    ]) {
      const { sheet } = setup({ created });
      expect(await sheet({ uid: UID, priceId: PRICE })).toEqual({
        ok: false,
        code: 'upstream_error',
      });
    }
  });

  it('does not count a canceled or expired subscription, or one of another price or another customer', async () => {
    const { fake, sheet } = setup();
    fake.seed('cus_fake1', PRICE, 'canceled', 'sub_old1');
    fake.seed('cus_fake1', PRICE, 'incomplete_expired', 'sub_old2');
    fake.seed('cus_fake1', 'price_other', 'active', 'sub_other1');
    fake.seed('cus_fake9', PRICE, 'active', 'sub_other2');
    expect((await sheet({ uid: UID, priceId: PRICE })).ok).toBe(true);
    expect(fake.createCalls).toHaveLength(1);
    // read for what is held, and again before and after the subscription is made
    expect(fake.listCalls).toEqual(Array(3).fill({ customer: 'cus_fake1', price: PRICE }));
  });

  it('gives two calls in one ten-minute window one idempotency key, and different users, prices and windows different keys', async () => {
    const a = subscriptionIdempotencyKey(UID, PRICE, NOW);
    expect(subscriptionIdempotencyKey(UID, PRICE, NOW + 9 * 60 * 1000)).toBe(a);
    expect(subscriptionIdempotencyKey(UID, PRICE, NOW + 11 * 60 * 1000)).not.toBe(a);
    expect(subscriptionIdempotencyKey('uid-other', PRICE, NOW)).not.toBe(a);
    expect(subscriptionIdempotencyKey(UID, 'price_other', NOW)).not.toBe(a);
    // a subscription that exists already makes a new request, whatever the order of the ids
    expect(subscriptionIdempotencyKey(UID, PRICE, NOW, ['sub_a'])).not.toBe(a);
    expect(subscriptionIdempotencyKey(UID, PRICE, NOW, ['sub_a', 'sub_b'])).toBe(
      subscriptionIdempotencyKey(UID, PRICE, NOW, ['sub_b', 'sub_a']),
    );
    expect(a).toMatch(/^kit-sub-[a-f0-9]{64}$/);
    expect(a).not.toContain(UID);
    const { fake, sheet } = setup();
    await sheet({ uid: UID, priceId: PRICE });
    // the sheet's key also names the customer, so a replaced customer never reuses it
    const own = subscriptionIdempotencyKey(UID, PRICE, NOW, [], false, 'cus_fake1');
    expect(own).not.toBe(a);
    expect(fake.createCalls[0]?.idempotencyKey).toBe(own);
  });

  it('makes a new request, not a replay of the old one, for a subscription after the first was canceled in the same window', async () => {
    const { fake, sheet } = setup();
    await sheet({ uid: UID, priceId: PRICE });
    fake.setStatus('sub_fake1', 'canceled');
    const again = await sheet({ uid: UID, priceId: PRICE }); // the clock has not moved: same window
    expect(again).toMatchObject({ ok: true, clientSecret: 'pi_fake_sub_fake2_secret_fake' });
    expect(fake.createCalls).toHaveLength(2);
    expect(fake.createCalls[1]?.idempotencyKey).not.toBe(fake.createCalls[0]?.idempotencyKey);
  });

  it('gives each user their own customer and subscription', async () => {
    const { fake, sheet } = setup();
    const one = await sheet({ uid: 'uid-a', priceId: PRICE });
    const two = await sheet({ uid: 'uid-b', priceId: PRICE });
    expect(one).toMatchObject({ customerId: 'cus_fake1' });
    expect(two).toMatchObject({ customerId: 'cus_fake2' });
    expect(fake.createCalls).toHaveLength(2);
  });
});

describe('createSubscriptionSheet: trials', () => {
  const withTrial = () => {
    const trials = createMemoryTrialStore();
    return { trials, ...setup({}, { trialDays: { [PRICE]: 14 }, trials }) };
  };

  it('sends the trial length from the config for the first subscription and returns the setup intent secret', async () => {
    const { fake, sheet, logs } = withTrial();
    const result = await sheet({ uid: UID, priceId: PRICE });
    expect(fake.createCalls[0]?.params.trial_period_days).toBe(14);
    expect(result).toEqual({
      ok: true,
      clientSecret: 'seti_fake_sub_fake1_secret_fake',
      intentType: 'setup',
      ephemeralKeySecret: 'ek_test_fakesecret1',
      customerId: 'cus_fake1',
    });
    expect(logs).toEqual([{ code: 'subscription_sheet_created' }]);
  });

  it('tells Stripe to cancel a trial that ends with no payment method, and sends that only with a trial', async () => {
    const { fake, sheet } = withTrial();
    await sheet({ uid: UID, priceId: PRICE });
    expect(fake.createCalls[0]?.params.trial_settings).toEqual({
      end_behavior: { missing_payment_method: 'cancel' },
    });
    const plain = setup();
    await plain.sheet({ uid: UID, priceId: PRICE });
    expect(plain.fake.createCalls[0]?.params).not.toHaveProperty('trial_settings');
  });

  it('gives a user the trial of a price once: after the first subscription is gone, the next has no trial and asks for the first payment', async () => {
    const { fake, sheet, clock } = withTrial();
    await sheet({ uid: UID, priceId: PRICE });
    fake.setStatus('sub_fake1', 'canceled');
    clock.ms += 60 * 60 * 1000;
    const again = await sheet({ uid: UID, priceId: PRICE });
    expect(fake.createCalls).toHaveLength(2);
    expect(fake.createCalls[1]?.params).not.toHaveProperty('trial_period_days');
    expect(again).toMatchObject({ ok: true, intentType: 'payment' });
  });

  it('gives another user their own trial, and a price without a trial none', async () => {
    const { fake, sheet } = withTrial();
    await sheet({ uid: 'uid-a', priceId: PRICE });
    await sheet({ uid: 'uid-b', priceId: PRICE });
    expect(fake.createCalls.map((c) => c.params.trial_period_days)).toEqual([14, 14]);
    const plain = setup();
    await plain.sheet({ uid: UID, priceId: PRICE });
    expect(plain.fake.createCalls[0]?.params).not.toHaveProperty('trial_period_days');
  });

  it('does not claim the trial again when it reuses an incomplete subscription', async () => {
    const { fake, sheet, trials, clock } = withTrial();
    await sheet({ uid: UID, priceId: PRICE });
    clock.ms += 60 * 60 * 1000;
    const again = await sheet({ uid: UID, priceId: PRICE });
    expect(again).toMatchObject({ ok: true, intentType: 'setup' });
    expect(fake.createCalls).toHaveLength(1);
    expect(await trials.claim(UID, PRICE, 'claim_test')).toBe(false); // claimed once, by the first call only
  });

  it('releases the trial when creating the subscription fails, so a retry still has it', async () => {
    const trials = createMemoryTrialStore();
    const failing = setup(
      { failCreate: Object.assign(new Error('bad request'), { statusCode: 400 }) },
      { trialDays: { [PRICE]: 14 }, trials },
    );
    expect(await failing.sheet({ uid: UID, priceId: PRICE })).toEqual({
      ok: false,
      code: 'upstream_rejected',
    });
    expect(await trials.claim(UID, PRICE, 'claim_test')).toBe(true); // the failed call did not use the trial up
  });

  it('releases the claim when the create call names a missing object: nothing was made', async () => {
    const trials = createMemoryTrialStore();
    const { sheet } = setup(
      {
        failCreate: Object.assign(new Error('no such price'), {
          statusCode: 400,
          code: 'resource_missing',
        }),
      },
      { trialDays: { [PRICE]: 14 }, trials },
    );
    expect((await sheet({ uid: UID, priceId: PRICE })).ok).toBe(false);
    expect(await trials.claim(UID, PRICE, 'claim_test')).toBe(true);
  });

  it('keeps the claim when the create call times out: Stripe may have made the subscription', async () => {
    const trials = createMemoryTrialStore();
    const { sheet } = setup(
      { failCreate: new Error('stripe down') },
      { trialDays: { [PRICE]: 14 }, trials },
    );
    expect(await sheet({ uid: UID, priceId: PRICE })).toEqual({
      ok: false,
      code: 'upstream_error',
    });
    expect(await trials.claim(UID, PRICE, 'claim_test')).toBe(false);
  });

  it('keeps the claim when the create call ends in a rate limit: an earlier try may have made the subscription', async () => {
    const trials = createMemoryTrialStore();
    const { sheet } = setup(
      { failCreate: Object.assign(new Error('rate limited'), { statusCode: 429 }) },
      { trialDays: { [PRICE]: 14 }, trials },
    );
    expect(await sheet({ uid: UID, priceId: PRICE })).toEqual({
      ok: false,
      code: 'upstream_error',
    });
    expect(await trials.claim(UID, PRICE, 'claim_test')).toBe(false);
  });

  it('keeps the trial used when the subscription was made and a later step fails, because a retry reuses that subscription', async () => {
    const trials = createMemoryTrialStore();
    const { sheet } = setup(
      { failKey: new Error('stripe down') },
      { trialDays: { [PRICE]: 14 }, trials },
    );
    expect(await sheet({ uid: UID, priceId: PRICE })).toEqual({
      ok: false,
      code: 'upstream_error',
    });
    expect(await trials.claim(UID, PRICE, 'claim_test')).toBe(false);
  });
});

describe('createSubscriptionSheet: what Stripe answers', () => {
  const refusedWith = async (options: FakeSubscriptionSheetOptions, code: string) => {
    const { sheet, logs } = setup(options);
    expect(await sheet({ uid: UID, priceId: PRICE })).toEqual({ ok: false, code });
    expect(logs).toEqual([{ code }]);
  };

  it('refuses a live-mode subscription or key, and anything that is not an explicit test-mode answer', async () => {
    await refusedWith({ created: { livemode: true } }, 'live_mode_refused');
    await refusedWith({ created: { livemode: undefined } }, 'live_mode_refused');
    await refusedWith({ key: { secret: 'ek_test_x', livemode: true } }, 'live_mode_refused');
    await refusedWith({ key: { secret: 'ek_test_x', livemode: undefined } }, 'live_mode_refused');
  });

  it('answers upstream_error when a secret is missing or empty', async () => {
    await refusedWith(
      { created: { invoiceClientSecret: null, setupClientSecret: null } },
      'upstream_error',
    );
    await refusedWith(
      { created: { invoiceClientSecret: '', setupClientSecret: '' } },
      'upstream_error',
    );
    await refusedWith(
      { created: { invoiceClientSecret: 5, setupClientSecret: null } },
      'upstream_error',
    );
    await refusedWith({ key: { secret: undefined, livemode: false } }, 'upstream_error');
    await refusedWith({ key: { secret: '', livemode: false } }, 'upstream_error');
  });

  it('answers upstream_error, with a fixed code and no message, when any call fails', async () => {
    for (const failure of [
      'failCustomer',
      'failPrice',
      'failKey',
      'failList',
      'failCreate',
    ] as const) {
      const { sheet, logs } = setup({ [failure]: new Error('boom ' + 'sk_' + 'test_secretvalue') });
      expect(await sheet({ uid: UID, priceId: PRICE }), failure).toEqual({
        ok: false,
        code: 'upstream_error',
      });
      expect(JSON.stringify(logs)).not.toContain('secretvalue');
      expect(JSON.stringify(logs)).not.toContain('boom');
    }
    const reuse = setup({ failRetrieve: new Error('boom') });
    reuse.fake.seed('cus_fake1', PRICE, 'incomplete');
    expect(await reuse.sheet({ uid: UID, priceId: PRICE })).toEqual({
      ok: false,
      code: 'upstream_error',
    });
  });

  it('logs fixed codes only: never a user, price, customer, subscription or secret', async () => {
    const { sheet, logs } = setup();
    await sheet({ uid: UID, priceId: PRICE });
    await sheet({ uid: UID, priceId: 'price_other' });
    const text = JSON.stringify(logs);
    for (const leak of [UID, PRICE, 'cus_', 'sub_', 'secret', 'ek_'])
      expect(text).not.toContain(leak);
  });

  it('is not changed by a logger that throws', async () => {
    const fake = createFakeSubscriptionSheetStripe();
    const sheet = createSubscriptionSheet({
      stripe: fake.client,
      store: createMemoryCustomerStore(),
      prices: { [PRICE]: 'subscription' },
      log: () => {
        throw new Error('logger down');
      },
    });
    expect((await sheet({ uid: UID, priceId: PRICE })).ok).toBe(true);
  });
});
