import { describe, expect, it } from 'vitest';
import { createMemoryTrialStore } from '../src/checkout/memory-trial-store.js';
import { subscriptionIdempotencyKey } from '../src/payment-sheet/subscription-key.js';
import { NOW, PRICE, UID, setupSheet as setup } from './support/subscription-sheet-setup.js';

/** The trial price, with a trial store that is a plain in-memory one: the first claim wins, the second is refused, as in Firestore. */
const withTrial = (extra: Parameters<typeof setup>[1] = {}) => {
  const trials = createMemoryTrialStore();
  return { trials, ...setup({}, { trialDays: { [PRICE]: 14 }, trials, ...extra }) };
};

describe('createSubscriptionSheet: a double tap on a trial price', () => {
  it('answers both calls with the first call’s subscription: one subscription, one trial, the same setup intent', async () => {
    const { fake, sheet, trials } = withTrial();
    const [a, b] = await Promise.all([
      sheet({ uid: UID, priceId: PRICE }),
      sheet({ uid: UID, priceId: PRICE }),
    ]);
    expect(a).toMatchObject({
      ok: true,
      intentType: 'setup',
      clientSecret: 'seti_fake_sub_fake1_secret_fake',
    });
    expect(b).toEqual(a);
    expect(fake.createCalls).toHaveLength(1);
    expect(fake.createCalls[0]?.params.trial_period_days).toBe(14);
    expect(fake.held).toHaveLength(1);
    expect(await trials.claim(UID, PRICE, 'claim_test')).toBe(false); // claimed once, by the winner only
  });

  it('answers any number of simultaneous calls with one subscription', async () => {
    const { fake, sheet } = withTrial();
    const answers = await Promise.all(
      Array.from({ length: 5 }, () => sheet({ uid: UID, priceId: PRICE })),
    );
    expect(answers.every((x) => x.ok && x.clientSecret === 'seti_fake_sub_fake1_secret_fake')).toBe(
      true,
    );
    expect(fake.createCalls).toHaveLength(1);
  });

  it('gives two different users each their own trial, also when they call at the same time', async () => {
    const { fake, sheet } = withTrial();
    const [a, b] = await Promise.all([
      sheet({ uid: 'uid-a', priceId: PRICE }),
      sheet({ uid: 'uid-b', priceId: PRICE }),
    ]);
    expect(a.ok && b.ok).toBe(true);
    expect(fake.createCalls.map((c) => c.params.trial_period_days)).toEqual([14, 14]);
  });

  it('does not wait at all when this call wins the trial claim', async () => {
    let slept = 0;
    const { fake, sheet } = withTrial({ sleep: () => ((slept += 1), Promise.resolve()) });
    expect(await sheet({ uid: UID, priceId: PRICE })).toMatchObject({
      ok: true,
      intentType: 'setup',
    });
    expect(slept).toBe(0);
    expect(fake.createCalls).toHaveLength(1);
  });

  it('does not wait when the user has had a subscription to the price before: the trial is simply used up', async () => {
    let slept = 0;
    const { fake, sheet, trials } = withTrial({ sleep: () => ((slept += 1), Promise.resolve()) });
    await trials.claim(UID, PRICE, 'claim_test');
    fake.seed('cus_fake1', PRICE, 'canceled', 'sub_old');
    expect(await sheet({ uid: UID, priceId: PRICE })).toMatchObject({
      ok: true,
      intentType: 'payment',
    });
    expect(slept).toBe(0);
    expect(fake.createCalls).toHaveLength(1);
    expect(fake.createCalls[0]?.params).not.toHaveProperty('trial_period_days');
  });

  it('waits a few times, then creates a subscription without the trial, when the trial is claimed but nothing is being created', async () => {
    let slept = 0;
    const { fake, sheet, trials } = withTrial({ sleep: () => ((slept += 1), Promise.resolve()) });
    await trials.claim(UID, PRICE, 'claim_test'); // for example a Checkout session that was started and never finished
    expect(await sheet({ uid: UID, priceId: PRICE })).toMatchObject({
      ok: true,
      intentType: 'payment',
    });
    expect(slept).toBe(4);
    expect(fake.createCalls).toHaveLength(1);
    expect(fake.createCalls[0]?.params).not.toHaveProperty('trial_period_days');
  });

  it('stops waiting as soon as the other call’s subscription shows up, and refuses when it is already the user’s', async () => {
    let slept = 0;
    const { fake, sheet, trials } = withTrial({
      sleep: () => {
        slept += 1;
        if (slept === 2) fake.seed('cus_fake1', PRICE, 'active', 'sub_paid');
        return Promise.resolve();
      },
    });
    await trials.claim(UID, PRICE, 'claim_test');
    expect(await sheet({ uid: UID, priceId: PRICE })).toEqual({
      ok: false,
      code: 'already_subscribed',
    });
    expect(slept).toBe(2);
    expect(fake.createCalls).toEqual([]);
  });

  it('never sends the same idempotency key with and without the trial', async () => {
    const withIt = subscriptionIdempotencyKey(UID, PRICE, NOW, [], true);
    const without = subscriptionIdempotencyKey(UID, PRICE, NOW, [], false);
    expect(withIt).not.toBe(without);
    expect(subscriptionIdempotencyKey(UID, PRICE, NOW, [])).toBe(without);
    const { fake, sheet, trials } = withTrial();
    await trials.claim(UID, PRICE, 'claim_test');
    await sheet({ uid: UID, priceId: PRICE });
    expect(fake.createCalls[0]?.idempotencyKey).toBe(
      subscriptionIdempotencyKey(UID, PRICE, NOW, [], false, 'cus_fake1'),
    );
  });

  it('releases the trial when the winner fails to create, so the next call still has it', async () => {
    const { fake, sheet } = withTrial();
    const create = fake.client.subscriptions.create.bind(fake.client.subscriptions);
    let first = true;
    (fake.client.subscriptions as { create: unknown }).create = (
      ...args: Parameters<typeof create>
    ) => {
      if (first) {
        first = false;
        return Promise.reject(Object.assign(new Error('bad request'), { statusCode: 400 }));
      }
      return create(...args);
    };
    expect(await sheet({ uid: UID, priceId: PRICE })).toEqual({
      ok: false,
      code: 'upstream_rejected',
    });
    expect(await sheet({ uid: UID, priceId: PRICE })).toMatchObject({
      ok: true,
      intentType: 'setup',
    });
  });
});
