import { describe, expect, it, vi } from 'vitest';
import { createMemoryTrialStore } from '../src/checkout/memory-trial-store.js';
import type { SubscriptionSheetStripeClient } from '../src/payment-sheet/subscription-types.js';
import { PRICE_RECURRING } from './support/fake-subscription-sheet-stripe.js';
import { PRICE, UID, setupSheet } from './support/subscription-sheet-setup.js';

const OTHER = 'price_recurring2';
const PENDING = { ok: false, code: 'payment_pending' };
const SUBSCRIBED = { ok: false, code: 'already_subscribed' };

describe('createSubscriptionSheet: one price of a group has a trial and two sheets open at once', () => {
  const build = () =>
    setupSheet(
      { prices: { [PRICE]: PRICE_RECURRING, [OTHER]: { ...PRICE_RECURRING, id: OTHER } } },
      {
        prices: { [PRICE]: 'subscription', [OTHER]: 'subscription' },
        priceGroups: { plan: [PRICE, OTHER] },
        trialDays: { [PRICE]: 14 },
        trials: createMemoryTrialStore(),
      },
    );

  it('ends the unpaid subscription it made when the other price is already trialing', async () => {
    const t = build();
    const create = t.fake.client.subscriptions.create.bind(t.fake.client.subscriptions);
    t.fake.client.subscriptions.create = async (params, options) => {
      const made = await create(params, options);
      // the trial price of the group gets its subscription while this call made its own
      t.fake.seed(params.customer, PRICE, 'trialing', 'sub_trial', 'setup');
      return made;
    };
    expect(await t.sheet({ uid: UID, priceId: OTHER })).toEqual(SUBSCRIBED);
    expect(t.fake.cancelCalls).toEqual(['sub_fake1']);
    expect(t.fake.held.find((h) => h.subscription.id === 'sub_fake1')?.subscription.status).toBe(
      'incomplete_expired',
    );
  });

  it('leaves no unpaid subscription behind when both prices are asked at once', async () => {
    const t = build();
    await Promise.all([
      t.sheet({ uid: UID, priceId: PRICE }),
      t.sheet({ uid: UID, priceId: OTHER }),
    ]);
    expect(t.fake.held.filter((h) => h.subscription.status === 'incomplete')).toEqual([]);
  });
});

describe('createSubscriptionSheet: the other price is handed out before the trial call makes its subscription', () => {
  const build = (cancelTrial?: 'refused' | 'absent') => {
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
    const subscriptions = t.fake.client.subscriptions;
    if (cancelTrial === 'absent') delete subscriptions.cancelTrial;
    if (cancelTrial === 'refused')
      subscriptions.cancelTrial = () => Promise.reject(new Error('Stripe is down'));
    const create = subscriptions.create.bind(subscriptions);
    // the other price's call finishes between the trial call's last look and its create
    let otherAnswer: unknown;
    subscriptions.create = async (params, options) => {
      if (params.items[0]?.price === PRICE && otherAnswer === undefined) {
        otherAnswer = await t.sheet({ uid: UID, priceId: OTHER });
      }
      return create(params, options);
    };
    const statuses = () => t.fake.held.map((h) => h.subscription.status).sort();
    return { ...t, trials, statuses, other: () => otherAnswer };
  };

  it('ends the trial subscription it made and gives the trial back', async () => {
    const t = build();
    expect(await t.sheet({ uid: UID, priceId: PRICE })).toEqual(PENDING);
    expect(t.other()).toMatchObject({ ok: true, intentType: 'payment' });
    expect(t.statuses()).toEqual(['canceled', 'incomplete']);
    // the sheet of the other price can be opened again, and the trial was not used up
    expect(await t.sheet({ uid: UID, priceId: OTHER })).toMatchObject({ ok: true });
    expect(await t.trials.claim(UID, PRICE, 'later')).toBe(true);
  });

  it('keeps the trial claim and logs when the trial subscription cannot be ended', async () => {
    const t = build('refused');
    expect(await t.sheet({ uid: UID, priceId: PRICE })).toEqual(PENDING);
    expect(t.statuses()).toEqual(['incomplete', 'trialing']);
    expect(t.logs.map((l) => l.code)).toContain('unpaid_end_failed');
    expect(await t.trials.claim(UID, PRICE, 'later')).toBe(false);
  });

  it('leaves it as before for a client without cancelTrial', async () => {
    const t = build('absent');
    expect(await t.sheet({ uid: UID, priceId: PRICE })).toEqual(PENDING);
    expect(t.statuses()).toEqual(['incomplete', 'trialing']);
    expect(await t.trials.claim(UID, PRICE, 'later')).toBe(false);
  });
});

describe('createSubscriptionSheet: one price, automatic tax, and an address that changes between two calls', () => {
  const ADDRESS = {
    line1: '1 Test Street',
    line2: null,
    city: 'Testville',
    state: 'CA',
    postal_code: '94080',
    country: 'US',
  };
  type Answer = Awaited<
    ReturnType<NonNullable<SubscriptionSheetStripeClient['customers']['retrieve']>>
  >;
  /** Each read of the customer answers a different postal code, so each overlapping call sends its own key. */
  const build = (address: () => Answer) => {
    const made = setupSheet();
    const client = made.fake.client;
    const retrieve = vi.fn(() => Promise.resolve(address()));
    const { sheet } = setupSheet(
      {},
      {
        automaticTax: true,
        stripe: { ...client, customers: { ...client.customers, retrieve } },
        store: made.store,
        log: (entry) => made.logs.push(entry),
      },
    );
    return { ...made, sheet };
  };
  const changing = () => {
    let n = 0;
    return (): Answer => {
      n += 1;
      return { deleted: false, address: { ...ADDRESS, postal_code: String(94000 + n) } };
    };
  };

  it('ends what each call made, answers payment_pending, and lets the next try through', async () => {
    const t = build(changing());
    const [a, b] = await Promise.all([
      t.sheet({ uid: UID, priceId: PRICE }),
      t.sheet({ uid: UID, priceId: PRICE }),
    ]);
    expect([a, b]).toEqual([PENDING, PENDING]);
    expect(t.fake.createCalls).toHaveLength(2);
    expect(t.fake.createCalls[0]?.idempotencyKey).not.toBe(t.fake.createCalls[1]?.idempotencyKey);
    expect(t.fake.held.filter((h) => h.subscription.status === 'incomplete')).toEqual([]);

    const next = await t.sheet({ uid: UID, priceId: PRICE });
    expect(next).toMatchObject({ ok: true, intentType: 'payment' });
    expect(t.fake.held.filter((h) => h.subscription.status === 'incomplete')).toHaveLength(1);
  });

  it('never hands out two payable subscriptions for the price', async () => {
    const t = build(changing());
    const answers = await Promise.all([
      t.sheet({ uid: UID, priceId: PRICE }),
      t.sheet({ uid: UID, priceId: PRICE }),
    ]);
    expect(answers.filter((x) => x.ok)).toHaveLength(0);
  });

  it('does not end a subscription a repeated request shares: the same address, the same key', async () => {
    const t = build(() => ({ deleted: false, address: ADDRESS }));
    const answers = await Promise.all([
      t.sheet({ uid: UID, priceId: PRICE }),
      t.sheet({ uid: UID, priceId: PRICE }),
    ]);
    expect(answers.every((x) => x.ok)).toBe(true);
    expect(t.fake.cancelCalls).toEqual([]);
    expect(t.fake.held.filter((h) => h.subscription.status === 'incomplete')).toHaveLength(1);
  });

  it('does not end a subscription it reused', async () => {
    const t = build(changing());
    t.fake.seed('cus_fake1', PRICE, 'incomplete', 'sub_seed1');
    const answer = await t.sheet({ uid: UID, priceId: PRICE });
    expect(answer).toMatchObject({ ok: true });
    expect(t.fake.cancelCalls).toEqual([]);
  });

  it("leaves another user's subscription of the customer alone", async () => {
    const t = build(changing());
    const create = t.fake.client.subscriptions.create.bind(t.fake.client.subscriptions);
    t.fake.client.subscriptions.create = async (params, options) => {
      const made = await create(params, options);
      t.fake.seed(params.customer, PRICE, 'incomplete', 'sub_foreign', 'invoice', 'uid-other');
      return made;
    };
    expect(await t.sheet({ uid: UID, priceId: PRICE })).toMatchObject({ ok: true });
    expect(t.fake.cancelCalls).toEqual([]);
  });
});

describe('createSubscriptionSheet: a failed end of an unpaid subscription is logged', () => {
  class StripePermissionError extends Error {
    override name = 'StripePermissionError';
    code = 'permission_error';
  }
  const refused = () =>
    Promise.reject(new StripePermissionError('secret detail sub_seed1 cus_fake1'));
  const group = {
    prices: { [PRICE]: 'subscription' as const, [OTHER]: 'subscription' as const },
    priceGroups: { plan: [PRICE, OTHER] },
  };
  const fakePrices = {
    prices: { [PRICE]: PRICE_RECURRING, [OTHER]: { ...PRICE_RECURRING, id: OTHER } },
  };
  const FAILED = {
    code: 'unpaid_end_failed',
    errorClass: 'StripePermissionError',
    errorCode: 'permission_error',
  };

  it('names the error class when the unpaid subscription of another price cannot be ended', async () => {
    const t = setupSheet(fakePrices, { ...group, endUnpaidForAnotherPrice: true });
    const customer = await t.store.putIfAbsent(UID, 'cus_fake1');
    t.fake.seed(customer, PRICE, 'incomplete');
    t.fake.client.subscriptions.cancelUnpaid = refused;
    expect(await t.sheet({ uid: UID, priceId: OTHER })).toEqual(PENDING);
    expect(t.logs).toContainEqual(FAILED);
    expect(JSON.stringify(t.logs)).not.toMatch(/secret detail|sub_seed1|cus_fake1/);
  });

  it('names the error class when the call cannot end the subscription it made', async () => {
    const t = setupSheet(fakePrices, group);
    t.fake.client.subscriptions.cancelUnpaid = refused;
    await Promise.all([
      t.sheet({ uid: UID, priceId: PRICE }),
      t.sheet({ uid: UID, priceId: OTHER }),
    ]);
    expect(t.logs).toContainEqual(FAILED);
    expect(JSON.stringify(t.logs)).not.toMatch(/secret detail|sub_fake|cus_fake1/);
  });

  it('logs nothing when the end works', async () => {
    const t = setupSheet(fakePrices, { ...group, endUnpaidForAnotherPrice: true });
    const customer = await t.store.putIfAbsent(UID, 'cus_fake1');
    t.fake.seed(customer, PRICE, 'incomplete');
    expect(await t.sheet({ uid: UID, priceId: OTHER })).toMatchObject({ ok: true });
    expect(t.logs.map((l) => l.code)).not.toContain('unpaid_end_failed');
  });
});
