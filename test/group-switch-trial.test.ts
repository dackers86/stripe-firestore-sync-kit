import { describe, expect, it } from 'vitest';
import { createCheckoutSession } from '../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createMemoryTrialStore } from '../src/checkout/memory-trial-store.js';
import { createFakeStripe } from './support/fake-stripe.js';
import { PRICE_RECURRING } from './support/fake-subscription-sheet-stripe.js';
import { PRICE, UID, setupSheet } from './support/subscription-sheet-setup.js';

const MONTHLY = 'price_monthly';
const YEARLY = 'price_yearly';
const GROUPS = { plan: [MONTHLY, YEARLY] };

async function checkoutRig(yearlyTrial: number | undefined) {
  let time = Date.parse('2026-11-26T12:00:00Z');
  const fake = createFakeStripe({ clock: () => time });
  const store = createMemoryCustomerStore();
  await store.putIfAbsent(UID, 'cus_existing');
  const trials = createMemoryTrialStore();
  const checkout = createCheckoutSession({
    stripe: fake.client,
    store,
    trials,
    priceGroups: GROUPS,
    prices: { [MONTHLY]: 'subscription', [YEARLY]: 'subscription' },
    options: {
      [MONTHLY]: { trialDays: 14 },
      ...(yearlyTrial === undefined ? {} : { [YEARLY]: { trialDays: yearlyTrial } }),
    },
    successUrls: ['https://app.example/ok'],
    cancelUrls: ['https://app.example/no'],
    now: () => time,
    sleep: () => Promise.resolve(),
  });
  const buy = (priceId: string) => checkout({ uid: UID, priceId });
  const later = () => {
    time += 61_000;
  };
  return { fake, trials, buy, later };
}

describe('checkout: switching to another price of a group with an open trial session', () => {
  it('carries the unused trial with the days of the new price', async () => {
    const t = await checkoutRig(30);
    await t.buy(MONTHLY);
    t.later();
    await t.buy(YEARLY);
    expect(t.fake.sessionCalls.at(-1)?.subscription_data?.trial_period_days).toBe(30);
    expect(t.fake.open()).toHaveLength(1);
    expect(t.fake.sessions[0]?.metadata['trialPriceId']).toBe('');
  });

  it('gives the claim back when the new price has no trial', async () => {
    const t = await checkoutRig(undefined);
    await t.buy(MONTHLY);
    t.later();
    await t.buy(YEARLY);
    expect(t.fake.sessionCalls.at(-1)?.subscription_data).not.toHaveProperty('trial_period_days');
    expect(await t.trials.claim(UID, MONTHLY, 'next')).toBe(true);
    expect(await t.trials.claim(UID, YEARLY, 'next')).toBe(true);
  });
});

const OTHER = 'price_recurring2';

function sheetRig(otherTrial: number | undefined) {
  const trials = createMemoryTrialStore();
  const t = setupSheet(
    { prices: { [PRICE]: PRICE_RECURRING, [OTHER]: { ...PRICE_RECURRING, id: OTHER } } },
    {
      prices: { [PRICE]: 'subscription', [OTHER]: 'subscription' },
      trialDays: { [PRICE]: 14, ...(otherTrial === undefined ? {} : { [OTHER]: otherTrial }) },
      trials,
      priceGroups: { plan: [PRICE, OTHER] },
    },
  );
  /** A Checkout session of the first price, as the checkout function leaves it, with the trial claimed. */
  const session = async (status: 'open' | 'complete', subscription: string | null = null) => {
    await trials.claim(UID, PRICE, 'from-checkout');
    await trials.claim(UID, OTHER, 'from-checkout');
    const made = {
      id: 'cs_1',
      status: status as string,
      created: Math.floor(t.clock.ms / 1000),
      subscription,
      metadata: {
        kitPriceId: PRICE,
        trialPriceId: PRICE,
        trialClaimId: 'from-checkout',
      } as Record<string, string>,
    };
    Object.assign(t.fake.client.checkout.sessions, {
      list: () => Promise.resolve([{ ...made, metadata: { ...made.metadata } }]),
      expire: () => {
        made.status = 'expired';
        return Promise.resolve({});
      },
    });
    return made;
  };
  /** A subscription of the first price that the user already has. */
  const holds = (status: string) =>
    t.fake.client.subscriptions
      .create(
        {
          customer: 'cus_fake1',
          items: [{ price: PRICE, quantity: 1 }],
          metadata: { firebaseUid: UID },
        } as never,
        { idempotencyKey: 'earlier' },
      )
      .then((s) => {
        t.fake.setStatus(s.id, status);
      });
  return { ...t, trials, session, holds };
}

describe('payment sheet: prices held as one', () => {
  it('closes an open session of another price and carries its trial', async () => {
    const t = sheetRig(30);
    const made = await t.session('open');
    await t.sheet({ uid: UID, priceId: OTHER });
    expect(made.status).toBe('expired');
    expect(t.fake.createCalls[0]?.params.trial_period_days).toBe(30);
  });

  it('gives the claim back when the new price has no trial', async () => {
    const t = sheetRig(undefined);
    const made = await t.session('open');
    await t.sheet({ uid: UID, priceId: OTHER });
    expect(made.status).toBe('expired');
    expect(await t.trials.claim(UID, PRICE, 'next')).toBe(true);
  });

  it.each(['active', 'trialing', 'past_due', 'unpaid', 'paused'])(
    'refuses when another price of the group is %s',
    async (status) => {
      const t = sheetRig(14);
      await t.holds(status);
      await expect(t.sheet({ uid: UID, priceId: OTHER })).resolves.toEqual({
        ok: false,
        code: 'already_subscribed',
      });
      expect(t.fake.createCalls).toHaveLength(1);
    },
  );

  it('answers payment_pending while another price of the group waits for its payment', async () => {
    const t = sheetRig(14);
    await t.holds('incomplete');
    await expect(t.sheet({ uid: UID, priceId: OTHER })).resolves.toEqual({
      ok: false,
      code: 'payment_pending',
    });
    expect(t.fake.createCalls).toHaveLength(1);
  });

  it('allows the other price once the subscription has ended', async () => {
    const t = sheetRig(14);
    await t.holds('canceled');
    await expect(t.sheet({ uid: UID, priceId: OTHER })).resolves.toMatchObject({ ok: true });
  });

  it('refuses when a session of another price was just paid', async () => {
    const t = sheetRig(14);
    await t.session('complete', 'sub_paid');
    Object.assign(t.fake.client.subscriptions, {
      retrieve: () => Promise.resolve({ id: 'sub_paid', status: 'active', priceIds: [PRICE] }),
    });
    await expect(t.sheet({ uid: UID, priceId: OTHER })).resolves.toEqual({
      ok: false,
      code: 'already_subscribed',
    });
  });

  it('refuses when another price of the group appears while the subscription is made', async () => {
    const t = sheetRig(14);
    const create = t.fake.client.subscriptions.create.bind(t.fake.client.subscriptions);
    let added = false;
    Object.assign(t.fake.client.subscriptions, {
      create: async (...args: Parameters<typeof create>) => {
        const made = await create(...args);
        if (!added) {
          added = true; // the subscription added here is made with this same function
          await t.holds('active');
        }
        return made;
      },
    });
    await expect(t.sheet({ uid: UID, priceId: OTHER })).resolves.toEqual({
      ok: false,
      code: 'already_subscribed',
    });
  });
});
