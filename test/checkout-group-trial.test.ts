import { describe, expect, it } from 'vitest';
import { createCheckoutSession } from '../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createMemoryTrialStore } from '../src/checkout/memory-trial-store.js';
import type { TrialStore } from '../src/checkout/types.js';
import { createFakeStripe } from './support/fake-stripe.js';

const UID = 'uid-fake-001';
const MONTHLY = 'price_monthly';
const YEARLY = 'price_yearly';
const OTHER = 'price_other_plan';
const GROUPS = { plan: [MONTHLY, YEARLY] };

async function setup(over: { priceGroups?: typeof GROUPS; trials?: TrialStore } = {}) {
  const fake = createFakeStripe();
  const store = createMemoryCustomerStore();
  await store.putIfAbsent(UID, 'cus_existing');
  const trials = over.trials ?? createMemoryTrialStore();
  const checkout = createCheckoutSession({
    stripe: fake.client,
    store,
    trials,
    prices: { [MONTHLY]: 'subscription', [YEARLY]: 'subscription', [OTHER]: 'subscription' },
    options: {
      [MONTHLY]: { trialDays: 14 },
      [YEARLY]: { trialDays: 14 },
      [OTHER]: { trialDays: 14 },
    },
    successUrls: ['https://app.example/ok'],
    cancelUrls: ['https://app.example/no'],
    sleep: () => Promise.resolve(),
    ...(over.priceGroups === undefined ? {} : { priceGroups: over.priceGroups }),
  });
  const trialOfLast = () => fake.sessionCalls.at(-1)?.subscription_data?.trial_period_days;
  return { fake, trials, buy: (priceId: string) => checkout({ uid: UID, priceId }), trialOfLast };
}

describe('one trial for a group of prices', () => {
  it('gives the trial of one price of a group once: the other price has none', async () => {
    const t = await setup({ priceGroups: GROUPS });
    await t.buy(MONTHLY);
    expect(t.trialOfLast()).toBe(14);
    await t.fake.client.checkout.sessions.expire('cs_test_fake1');
    // a session that was paid and ended leaves the claim in place: the user asks for the other price of the group
    await t.buy(YEARLY);
    expect(t.trialOfLast()).toBeUndefined();
  });

  it('honours a claim already stored for another price of the group', async () => {
    const trials = createMemoryTrialStore();
    await trials.claim(UID, YEARLY, 'claim-from-before');
    const t = await setup({ priceGroups: GROUPS, trials });
    await t.buy(MONTHLY);
    expect(t.trialOfLast()).toBeUndefined();
    // the refused claim left nothing behind
    expect(await trials.claim(UID, MONTHLY, 'again')).toBe(true);
  });

  it('keeps a trial per price for a price outside every group, and with no groups', async () => {
    const grouped = await setup({ priceGroups: GROUPS });
    await grouped.buy(MONTHLY);
    await grouped.buy(OTHER);
    expect(grouped.trialOfLast()).toBe(14);
    const none = await setup();
    await none.buy(MONTHLY);
    await none.fake.client.checkout.sessions.expire('cs_test_fake1');
    await none.buy(YEARLY);
    expect(none.trialOfLast()).toBe(14);
  });

  it('gives every price of the group back together when the session cannot be made', async () => {
    const trials = createMemoryTrialStore();
    const failing = createFakeStripe({
      failSession: Object.assign(new Error('boom'), { statusCode: 400 }),
    });
    const store = createMemoryCustomerStore();
    await store.putIfAbsent(UID, 'cus_existing');
    const checkout = createCheckoutSession({
      stripe: failing.client,
      store,
      trials,
      priceGroups: GROUPS,
      prices: { [MONTHLY]: 'subscription', [YEARLY]: 'subscription' },
      options: { [MONTHLY]: { trialDays: 14 }, [YEARLY]: { trialDays: 14 } },
      successUrls: ['https://app.example/ok'],
      cancelUrls: ['https://app.example/no'],
      sleep: () => Promise.resolve(),
    });
    expect(await checkout({ uid: UID, priceId: MONTHLY })).toMatchObject({ ok: false });
    expect(await trials.claim(UID, MONTHLY, 'a')).toBe(true);
    expect(await trials.claim(UID, YEARLY, 'b')).toBe(true);
  });
});
