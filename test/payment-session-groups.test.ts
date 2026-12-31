import { describe, expect, it } from 'vitest';
import { createCheckoutSession } from '../src/checkout/create-session.js';
import { closeCheckout } from '../src/payment-sheet/close-checkout.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { checkoutSessionCalls } from '../src/checkout/stripe-client.js';
import { createFakeStripe } from './support/fake-stripe.js';

const UID = 'uid-fake-001';
const PLAN = 'price_plan';
const ONE_OFF = 'price_one_off';
const NOW = Date.parse('2026-12-31T12:00:00Z');

/** A one-off price and a subscription price in one group, and an open payment-mode session of the one-off price. */
async function world() {
  const fake = createFakeStripe({ clock: () => NOW });
  const store = createMemoryCustomerStore();
  await store.putIfAbsent(UID, 'cus_existing');
  const checkout = createCheckoutSession({
    stripe: fake.client,
    store,
    prices: { [PLAN]: 'subscription', [ONE_OFF]: 'payment' },
    priceGroups: { all: [PLAN, ONE_OFF] },
    successUrls: ['https://app.example/ok'],
    cancelUrls: ['https://app.example/no'],
    now: () => NOW,
    sleep: () => Promise.resolve(),
  });
  return { fake, checkout };
}

describe('a payment-mode session carries the price id in its metadata', () => {
  it('does not affect a subscription checkout of a price in the same group', async () => {
    const t = await world();
    expect(await t.checkout({ uid: UID, priceId: ONE_OFF })).toMatchObject({ ok: true });
    expect(t.fake.sessions[0]?.metadata).toMatchObject({ kitPriceId: ONE_OFF });
    const result = await t.checkout({ uid: UID, priceId: PLAN });
    expect(result).toMatchObject({ ok: true });
    expect(t.fake.expireCalls).toEqual([]); // the one-off session is not expired as if it were a subscription checkout
    expect(t.fake.sessions.map((s) => s.status)).toEqual(['open', 'open']);
  });

  it('is not read as a paid subscription checkout by the payment sheet', async () => {
    const t = await world();
    await t.checkout({ uid: UID, priceId: ONE_OFF });
    const session = t.fake.sessions[0];
    if (session === undefined) throw new Error('no session');
    session.status = 'complete';
    const outcome = await closeCheckout({
      stripe: {
        checkout: { sessions: t.fake.client.checkout.sessions },
        subscriptions: { list: () => Promise.resolve([]), retrieve: () => Promise.resolve(null) },
      } as never,
      customer: 'cus_existing',
      priceId: PLAN,
      groupmates: [ONE_OFF],
      takeTrial: false,
      now: () => NOW,
    });
    expect(outcome).toMatchObject({ paid: false });
  });

  it('still reuses an open subscription-mode session of the price', async () => {
    const t = await world();
    const first = await t.checkout({ uid: UID, priceId: PLAN });
    expect(await t.checkout({ uid: UID, priceId: PLAN })).toEqual(first);
    expect(t.fake.sessions).toHaveLength(1);
  });

  it('is listed with its mode by the Stripe client', async () => {
    const stripe = {
      checkout: {
        sessions: {
          list: () => ({
            autoPagingToArray: () =>
              Promise.resolve([
                { id: 'cs_1', status: 'open', mode: 'payment', metadata: { kitPriceId: ONE_OFF } },
              ]),
          }),
        },
      },
    } as never;
    const [row] = await checkoutSessionCalls(stripe).list({ customer: 'cus_1' });
    expect(row).toMatchObject({ id: 'cs_1', mode: 'payment' });
  });
});
