import type Stripe from 'stripe';
import { describe, expect, it } from 'vitest';
import { createCheckoutSession } from '../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { SESSION_LOOKBACK_SECONDS } from '../src/checkout/one-session.js';
import { checkoutSessionCalls } from '../src/checkout/stripe-client.js';
import { closeCheckout } from '../src/payment-sheet/close-checkout.js';
import { createFakeStripe, type FakeStripeOptions } from './support/fake-stripe.js';

const UID = 'uid-fake-001';
const PRICE = 'price_sub1';
const NOW = Date.parse('2026-11-26T12:00:00Z');
const HOUR = 3_600_000;

/** A fake whose list calls are counted, and whose customer already has a long history of expired sessions. */
function world(options: FakeStripeOptions = {}, history = 300) {
  const fake = createFakeStripe({ clock: () => NOW, ...options });
  const reads: number[] = [];
  const sessionsApi = fake.client.checkout.sessions;
  const real = sessionsApi.list.bind(sessionsApi);
  fake.client.checkout.sessions.list = async (params) => {
    const rows = await real(params);
    reads.push(rows.length);
    return rows;
  };
  const store = createMemoryCustomerStore();
  const checkout = createCheckoutSession({
    stripe: fake.client,
    store,
    prices: { [PRICE]: 'subscription' },
    successUrls: ['https://app.example/ok'],
    cancelUrls: ['https://app.example/no'],
    now: () => NOW,
    sleep: () => Promise.resolve(),
  });
  const buy = () => checkout({ uid: UID, priceId: PRICE });
  const age = async () => {
    // the first call makes the customer; the history is then added to it
    await buy();
    const customer = fake.sessions[0]?.customer ?? '';
    for (let i = 0; i < history; i += 1) {
      fake.sessions.push({
        id: `cs_test_old${String(i)}`,
        status: 'expired',
        url: null,
        livemode: false,
        created: Math.floor(NOW / 1000) - (3 * 24 + 1) * 3600 - i,
        customer,
        metadata: { kitPriceId: PRICE },
        subscription: null,
      });
    }
    const first = fake.sessions[0];
    if (first) first.status = 'expired';
    reads.length = 0;
    return customer;
  };
  return { fake, reads, buy, age };
}

describe('a subscription checkout reads only the recent sessions of the customer', () => {
  it('does not read the sessions of earlier days, so a long history costs nothing more', async () => {
    const t = world();
    await t.age();
    const result = await t.buy();
    expect(result.ok).toBe(true);
    expect(t.reads.length).toBeGreaterThan(0);
    expect(Math.max(...t.reads)).toBeLessThan(5);
  });

  it('still reuses an open session and still refuses a paid one inside the window', async () => {
    const t = world({}, 0);
    const first = await t.buy();
    expect(await t.buy()).toEqual(first);
    expect(t.fake.pay('cs_test_fake1', 'incomplete')).toBe(true);
    expect(await t.buy()).toEqual({ ok: false, code: 'already_subscribed', status: 'incomplete' });
  });

  it('still refuses with payment_pending while a subscription waits for its first payment', async () => {
    const t = world({ subscriptions: [{ status: 'incomplete' }] }, 0);
    expect(await t.buy()).toEqual({ ok: false, code: 'payment_pending' });
  });

  it('asks Stripe for the two days before now, whatever the customer has', async () => {
    const asked: unknown[] = [];
    const stripe = {
      checkout: {
        sessions: {
          list: (params: unknown) => {
            asked.push(params);
            return { autoPagingToArray: () => Promise.resolve([]) };
          },
        },
      },
    } as unknown as Stripe;
    await checkoutSessionCalls(stripe).list({
      customer: 'cus_1',
      created: { gte: 1_000_000 },
    });
    expect(asked).toEqual([{ customer: 'cus_1', limit: 100, created: { gte: 1_000_000 } }]);
    expect(SESSION_LOOKBACK_SECONDS).toBe(48 * 3600);
  });

  it('keeps the payment sheet to the same window', async () => {
    const t = world({}, 300);
    const customer = await t.age();
    const outcome = await closeCheckout({
      stripe: t.fake.client as never,
      customer,
      priceId: PRICE,
      takeTrial: false,
      now: () => NOW + HOUR,
    });
    expect(outcome.paid).toBe(false);
    expect(Math.max(...t.reads)).toBeLessThan(5);
  });
});
