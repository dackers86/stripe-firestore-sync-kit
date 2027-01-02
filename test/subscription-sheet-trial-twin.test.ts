import { describe, expect, it } from 'vitest';
import { createMemoryTrialStore } from '../src/checkout/memory-trial-store.js';
import { PRICE_RECURRING } from './support/fake-subscription-sheet-stripe.js';
import { PRICE, UID, setupSheet } from './support/subscription-sheet-setup.js';

const OTHER = 'price_recurring2';
const PENDING = { ok: false, code: 'payment_pending' };
const SUBSCRIBED = { ok: false, code: 'already_subscribed' };
const request = { uid: UID, priceId: PRICE };

const build = () => {
  const trials = createMemoryTrialStore();
  const t = setupSheet(
    { prices: { [PRICE]: PRICE_RECURRING, [OTHER]: { ...PRICE_RECURRING, id: OTHER } } },
    {
      prices: { [PRICE]: 'subscription', [OTHER]: 'subscription' },
      priceGroups: { plan: [PRICE, OTHER] },
      trialDays: { [PRICE]: 14 },
      trials,
    },
  );
  const statuses = () =>
    Object.fromEntries(t.fake.held.map((h) => [h.subscription.id, h.subscription.status]));
  return { ...t, trials, statuses };
};
type Built = ReturnType<typeof build>;

/** A user whose earlier subscription to the price ended and who has not used the trial. */
const withEnded = async (status: string) => {
  const t = build();
  const customer = await t.store.putIfAbsent(UID, 'cus_fake1');
  t.fake.seed(customer, PRICE, status, 'sub_ended');
  return t;
};

/**
 * A double tap in which both calls list the subscriptions before either creates. The trial call creates and answers first, then `between` runs, then the
 * second call creates.
 */
const trialFirst = async (t: Built, between: () => void = () => undefined) => {
  const subscriptions = t.fake.client.subscriptions;
  const create = subscriptions.create.bind(subscriptions);
  let second: ReturnType<Built['sheet']> | undefined;
  let secondAtCreate = (): void => undefined;
  let goOn = (): void => undefined;
  const atCreate = new Promise<void>((resolve) => (secondAtCreate = resolve));
  const firstDone = new Promise<void>((resolve) => (goOn = resolve));
  subscriptions.create = async (params, options) => {
    if (params.trial_period_days !== undefined) {
      second = t.sheet(request);
      await atCreate;
    } else {
      secondAtCreate();
      await firstDone;
    }
    return create(params, options);
  };
  const first = await t.sheet(request);
  between();
  goOn();
  const answers = { first, second: await second };
  subscriptions.create = create;
  return answers;
};

/** A double tap in which the second call creates and answers before the trial call creates. */
const trialLast = async (t: Built) => {
  const subscriptions = t.fake.client.subscriptions;
  const create = subscriptions.create.bind(subscriptions);
  let second: Awaited<ReturnType<Built['sheet']>> | undefined;
  subscriptions.create = async (params, options) => {
    if (params.trial_period_days !== undefined) second = await t.sheet(request);
    return create(params, options);
  };
  const first = await t.sheet(request);
  subscriptions.create = create;
  return { first, second };
};

describe('createSubscriptionSheet: a double tap on a trial price after an ended subscription', () => {
  it.each(['canceled', 'incomplete_expired'])(
    'ends the second subscription when the first is trialing (earlier: %s)',
    async (ended) => {
      const t = await withEnded(ended);
      const { first, second } = await trialFirst(t);
      expect(first).toMatchObject({ ok: true, intentType: 'setup' });
      expect(second).toEqual(PENDING);
      expect(t.statuses()).toEqual({
        sub_ended: ended,
        sub_fake1: 'trialing',
        sub_fake2: 'incomplete_expired',
      });
      // the next try reuses the first call's trial subscription
      expect(await t.sheet(request)).toEqual(first);
      expect(t.fake.createCalls).toHaveLength(2);
    },
  );

  it('answers already_subscribed when the trial has no setup left to do', async () => {
    const t = await withEnded('canceled');
    const { second } = await trialFirst(t, () => {
      const made = t.fake.held.find((h) => h.subscription.id === 'sub_fake1');
      if (made) made.subscription = { ...made.subscription, setupClientSecret: null };
    });
    expect(second).toEqual(SUBSCRIBED);
    expect(t.statuses()['sub_fake2']).toBe('incomplete_expired');
  });

  it('ends the trial and gives it back when the second subscription was handed out first', async () => {
    const t = await withEnded('canceled');
    const { first, second } = await trialLast(t);
    expect(second).toMatchObject({ ok: true, intentType: 'payment' });
    expect(first).toEqual(PENDING);
    expect(t.statuses()).toEqual({
      sub_ended: 'canceled',
      sub_fake1: 'incomplete',
      sub_fake2: 'canceled',
    });
    expect(await t.trials.claim(UID, PRICE, 'later')).toBe(true);
  });

  it('keeps the trial claim and logs when that trial cannot be ended', async () => {
    const t = await withEnded('canceled');
    t.fake.client.subscriptions.cancelTrial = () => Promise.reject(new Error('Stripe is down'));
    const { first } = await trialLast(t);
    expect(first).toEqual(PENDING);
    expect(t.logs.map((l) => l.code)).toContain('unpaid_end_failed');
    expect(await t.trials.claim(UID, PRICE, 'later')).toBe(false);
  });

  it('never hands out both when the calls simply run at once', async () => {
    const t = await withEnded('canceled');
    const answers = await Promise.all([t.sheet(request), t.sheet(request)]);
    expect(answers.filter((a) => a.ok).length).toBeLessThan(2);
    expect(await t.sheet(request)).toMatchObject({ ok: true });
  });

  it('does the same after a trial that an overlap with another price ended', async () => {
    const t = build();
    const subscriptions = t.fake.client.subscriptions;
    const create = subscriptions.create.bind(subscriptions);
    let other = false;
    subscriptions.create = async (params, options) => {
      if (params.items[0]?.price === PRICE && !other) {
        other = true;
        await t.sheet({ uid: UID, priceId: OTHER });
      }
      return create(params, options);
    };
    expect(await t.sheet(request)).toEqual(PENDING); // the trial is ended and given back
    subscriptions.create = create;
    t.fake.setStatus('sub_fake1', 'incomplete_expired'); // the other price's sheet was never paid
    const { first, second } = await trialFirst(t);
    expect(first).toMatchObject({ ok: true, intentType: 'setup' });
    expect(second).toEqual(PENDING);
    expect(await t.sheet(request)).toEqual(first);
  });
});
