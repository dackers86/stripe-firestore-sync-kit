import { describe, expect, it } from 'vitest';
import {
  createCheckoutSession,
  defineCheckoutConfig,
  type CheckoutConfigInput,
} from '../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createMemoryTrialStore } from '../src/checkout/memory-trial-store.js';
import { createFakeStripe, type FakeStripeOptions } from './support/fake-stripe.js';

const UID = 'uid-fake-001';
const MONTHLY = 'price_monthly';
const YEARLY = 'price_yearly';
const OTHER = 'price_other_plan';
const OK = 'https://app.example/ok';
const NO = 'https://app.example/no';
const GROUPS = { plan: [MONTHLY, YEARLY] };

async function setup(
  stripeOptions: FakeStripeOptions = {},
  over: Partial<CheckoutConfigInput> = {},
) {
  let time = Date.parse('2026-11-26T12:00:00Z');
  const fake = createFakeStripe({ clock: () => time, ...stripeOptions });
  const store = createMemoryCustomerStore();
  await store.putIfAbsent(UID, 'cus_existing');
  const checkout = createCheckoutSession({
    stripe: fake.client,
    store,
    prices: { [MONTHLY]: 'subscription', [YEARLY]: 'subscription', [OTHER]: 'subscription' },
    successUrls: [OK],
    cancelUrls: [NO],
    now: () => time,
    sleep: () => Promise.resolve(),
    ...over,
  });
  const buy = (priceId: string) => checkout({ uid: UID, priceId });
  const later = (ms: number) => {
    time += ms;
  };
  return { fake, buy, later };
}

describe('a group of prices is held as one', () => {
  it('refuses a price when the user holds another price of its group', async () => {
    const t = await setup(
      { subscriptions: [{ status: 'past_due', price: MONTHLY }] },
      { priceGroups: GROUPS },
    );
    expect(await t.buy(YEARLY)).toMatchObject({ ok: false, code: 'already_subscribed' });
    expect(t.fake.sessionCalls).toHaveLength(0);
  });

  it('refuses the same price as before', async () => {
    const t = await setup(
      { subscriptions: [{ status: 'active', price: MONTHLY }] },
      { priceGroups: GROUPS },
    );
    expect(await t.buy(MONTHLY)).toMatchObject({ ok: false, code: 'already_subscribed' });
  });

  it('sells a price outside every group while the user holds a price of a group', async () => {
    const t = await setup(
      { subscriptions: [{ status: 'active', price: MONTHLY }] },
      { priceGroups: GROUPS },
    );
    expect(await t.buy(OTHER)).toMatchObject({ ok: true });
  });

  it('sells the other price when no group is set, as before', async () => {
    const t = await setup({ subscriptions: [{ status: 'active', price: MONTHLY }] });
    expect(await t.buy(YEARLY)).toMatchObject({ ok: true });
  });

  it('sells a price of the group when the held subscription is canceled', async () => {
    const t = await setup(
      { subscriptions: [{ status: 'canceled', price: MONTHLY }] },
      { priceGroups: GROUPS },
    );
    expect(await t.buy(YEARLY)).toMatchObject({ ok: true });
  });

  it('answers payment_pending while another price of the group waits for its first payment', async () => {
    const t = await setup(
      { subscriptions: [{ status: 'incomplete', price: MONTHLY }] },
      { priceGroups: GROUPS },
    );
    expect(await t.buy(YEARLY)).toEqual({ ok: false, code: 'payment_pending' });
  });

  it('reads the subscriptions of every price of the group, and of one price when there is no group', async () => {
    const grouped = await setup({}, { priceGroups: GROUPS });
    await grouped.buy(YEARLY);
    expect(new Set(grouped.fake.subscriptionCalls.map((c) => c.price))).toEqual(
      new Set([MONTHLY, YEARLY]),
    );
    const single = await setup();
    await single.buy(YEARLY);
    expect(single.fake.subscriptionCalls.every((c) => c.price === YEARLY)).toBe(true);
  });
});

describe('only one session of a group can be paid', () => {
  it('expires an open session of another price of the group, and leaves other prices alone', async () => {
    const t = await setup({}, { priceGroups: GROUPS });
    await t.buy(MONTHLY);
    await t.buy(OTHER);
    t.later(120_000);
    await t.buy(YEARLY);
    const status = (price: string) =>
      t.fake.sessions.filter((s) => s.metadata['kitPriceId'] === price).map((s) => s.status);
    expect(status(MONTHLY)).toEqual(['expired']);
    expect(status(OTHER)).toEqual(['open']);
    expect(status(YEARLY)).toEqual(['open']);
  });

  it('leaves the open session of another price alone when there is no group', async () => {
    const t = await setup();
    await t.buy(MONTHLY);
    t.later(120_000);
    await t.buy(YEARLY);
    expect(t.fake.open()).toHaveLength(2);
  });

  it('does not move the trial mark of the session it expires to the new price', async () => {
    const t = await setup(
      {},
      {
        priceGroups: GROUPS,
        options: { [MONTHLY]: { trialDays: 7 } },
        trials: createMemoryTrialStore(),
      },
    );
    await t.buy(MONTHLY);
    t.later(120_000);
    await t.buy(YEARLY);
    expect(t.fake.updateCalls).toEqual([]);
    expect(t.fake.sessions[0]?.status).toBe('expired');
    expect(t.fake.sessions[0]?.metadata['trialPriceId']).toBe(MONTHLY);
  });

  it('refuses a price of the group once a session of another price of it was paid', async () => {
    const t = await setup({}, { priceGroups: GROUPS });
    await t.buy(MONTHLY);
    t.fake.pay('cs_test_fake1', 'active');
    t.later(3_600_000);
    expect(await t.buy(YEARLY)).toMatchObject({ ok: false, code: 'already_subscribed' });
  });
});

describe('the price groups of the config', () => {
  const define = (priceGroups: unknown) =>
    defineCheckoutConfig({
      stripe: createFakeStripe().client,
      store: createMemoryCustomerStore(),
      prices: { [MONTHLY]: 'subscription', [YEARLY]: 'subscription', [OTHER]: 'subscription' },
      successUrls: [OK],
      cancelUrls: [NO],
      priceGroups: priceGroups as never,
    });

  it('accepts groups of two or more different prices and none', () => {
    expect(() => define(GROUPS)).not.toThrow();
    expect(() => define({ a: [MONTHLY, YEARLY, OTHER] })).not.toThrow();
    expect(() => define(undefined)).not.toThrow();
  });

  it.each([
    ['a group of one price', { plan: [MONTHLY] }],
    ['a price twice in a group', { plan: [MONTHLY, MONTHLY] }],
    ['a price in two groups', { a: [MONTHLY, YEARLY], b: [YEARLY, OTHER] }],
    ['something that is not a price id', { plan: [MONTHLY, 'prod_1'] }],
    ['an empty name', { '': [MONTHLY, YEARLY] }],
    ['groups that are a list', [[MONTHLY, YEARLY]]],
    ['a group that is not a list', { plan: MONTHLY }],
  ])('refuses %s', (_name, groups) => {
    expect(() => define(groups)).toThrow(TypeError);
  });
});
