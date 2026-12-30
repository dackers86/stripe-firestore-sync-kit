import { describe, expect, it } from 'vitest';
import { createCheckoutSession, type CheckoutConfigInput } from '../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createMemoryTrialStore } from '../src/checkout/memory-trial-store.js';
import {
  createSubscriptionSheet,
  type SubscriptionSheetConfigInput,
} from '../src/payment-sheet/create-subscription-sheet.js';
import type {
  SubscriptionSheetStripeClient,
  SubscriptionSheetSubscription,
} from '../src/payment-sheet/subscription-types.js';
import { createFakeStripe, type FakeStripeOptions } from './support/fake-stripe.js';

const UID = 'uid-fake-001';
const PRICE = 'price_sub1';
const CUSTOMER = 'cus_fake1';
const HOUR = 3_600_000;

const OTHER = {
  livemode: false,
  customerId: CUSTOMER,
  firebaseUid: UID,
  invoiceClientSecret: null,
  setupClientSecret: null,
};

/** One fake Stripe behind both surfaces: Checkout Sessions and the payment sheet's subscriptions live in the same account. */
function setup(
  options: FakeStripeOptions = {},
  over: {
    checkout?: Partial<CheckoutConfigInput>;
    sheet?: Partial<SubscriptionSheetConfigInput>;
  } = {},
) {
  let time = Date.parse('2026-11-27T12:00:00Z');
  const pause = options.pause ?? (() => Promise.resolve());
  const fake = createFakeStripe({ clock: () => time, ...options });
  const made = new Map<string, SubscriptionSheetSubscription>();
  const byKey = new Map<string, SubscriptionSheetSubscription>();
  const current = (id: string): SubscriptionSheetSubscription | null => {
    const found = made.get(id);
    const status = fake.subscriptions.find((s) => s.id === id)?.status;
    return found === undefined || status === undefined ? null : { ...found, status };
  };
  const sheetClient: SubscriptionSheetStripeClient = {
    customers: fake.client.customers,
    prices: {
      retrieve: (id) => Promise.resolve({ id, active: true, livemode: false, recurring: {} }),
    },
    ephemeralKeys: { create: () => Promise.resolve({ secret: 'ek_fake', livemode: false }) },
    checkout: fake.client.checkout,
    subscriptions: {
      list: (params) => fake.client.subscriptions.list(params),
      async retrieve(id) {
        await pause('subscriptions.retrieve');
        return current(id);
      },
      async create(params, requestOptions) {
        await pause('subscriptions.create');
        const first = byKey.get(requestOptions.idempotencyKey);
        if (first !== undefined) return first;
        const id = `sub_sheet${String(made.size + 1)}`;
        const trial = params.trial_period_days !== undefined;
        const subscription: SubscriptionSheetSubscription = {
          id,
          status: trial ? 'trialing' : 'incomplete',
          livemode: false,
          customerId: params.customer,
          priceIds: [PRICE],
          firebaseUid: UID,
          invoiceClientSecret: trial ? null : `pi_${id}_secret`,
          setupClientSecret: trial ? `seti_${id}_secret` : null,
        };
        made.set(id, subscription);
        byKey.set(requestOptions.idempotencyKey, subscription);
        fake.subscriptions.push({ id, status: subscription.status });
        return subscription;
      },
    },
  };
  const store = createMemoryCustomerStore();
  const shared = { store, prices: { [PRICE]: 'subscription' as const }, now: () => time };
  const checkout = createCheckoutSession({
    ...shared,
    stripe: fake.client,
    successUrls: ['https://app.example/ok'],
    cancelUrls: ['https://app.example/no'],
    sleep: () => Promise.resolve(),
    ...over.checkout,
  });
  const sheet = createSubscriptionSheet({
    ...shared,
    stripe: sheetClient,
    sleep: () => Promise.resolve(),
    ...over.sheet,
  });
  return {
    fake,
    store,
    sheetClient,
    web: () => checkout({ uid: UID, priceId: PRICE }),
    app: () => sheet({ uid: UID, priceId: PRICE }),
    later: (ms: number) => {
      time += ms;
    },
    /** Stripe expires an unpaid subscription after 23 hours. */
    expireUnpaid: () => {
      for (const s of fake.subscriptions) {
        if (s.status === 'incomplete') s.status = 'incomplete_expired';
      }
    },
    incomplete: () => fake.subscriptions.filter((s) => s.status === 'incomplete'),
  };
}

describe('Checkout first, then the payment sheet', () => {
  it('expires the open Checkout session before the sheet hands out its secret', async () => {
    const t = setup();
    expect((await t.web()).ok).toBe(true);
    expect((await t.app()).ok).toBe(true);
    expect(t.fake.open()).toEqual([]);
    expect(t.incomplete()).toHaveLength(1);
  });

  it('refuses the sheet when the Checkout session was paid, also while the payment is processed', async () => {
    for (const status of ['active', 'incomplete', 'trialing']) {
      const t = setup();
      await t.web();
      t.fake.pay('cs_test_fake1', status);
      expect(await t.app(), status).toEqual({ ok: false, code: 'already_subscribed' });
      expect(t.fake.subscriptions).toHaveLength(1);
    }
  });

  it('refuses the sheet when the session is paid while it is being expired', async () => {
    const t = setup({
      pause: (call) => {
        if (call === 'sessions.expire') t.fake.pay('cs_test_fake1');
        return Promise.resolve();
      },
    });
    await t.web();
    expect(await t.app()).toEqual({ ok: false, code: 'already_subscribed' });
    expect(t.fake.subscriptions).toHaveLength(1);
  });

  it('judges a paid session whose subscription the list of the price does not show', async () => {
    const cases = [
      { read: { status: 'active', priceIds: ['price_other'] }, sells: true },
      { read: { status: 'canceled', priceIds: [PRICE] }, sells: true },
      { read: { status: 'active', priceIds: [PRICE] }, sells: false },
      { read: null, sells: false },
    ];
    for (const { read, sells } of cases) {
      const t = setup();
      await t.web();
      t.fake.pay('cs_test_fake1');
      t.fake.subscriptions.length = 0; // the list of the price shows nothing
      const own: SubscriptionSheetStripeClient['subscriptions']['retrieve'] = (id) =>
        t.sheetClient.subscriptions.retrieve(id);
      const moved: typeof own = (id) =>
        id.startsWith('sub_sheet') ? own(id) : Promise.resolve(read && { ...OTHER, ...read, id });
      const sheet = createSubscriptionSheet({
        stripe: {
          ...t.sheetClient,
          subscriptions: { ...t.sheetClient.subscriptions, retrieve: moved },
        },
        store: t.store,
        prices: { [PRICE]: 'subscription' },
        now: () => Date.parse('2026-11-27T12:00:00Z'),
        sleep: () => Promise.resolve(),
      });
      expect(await sheet({ uid: UID, priceId: PRICE }), JSON.stringify(read)).toMatchObject(
        sells ? { ok: true } : { ok: false, code: 'already_subscribed' },
      );
    }
  });

  it('moves a Checkout trial to the sheet', async () => {
    const trials = createMemoryTrialStore();
    const t = setup(
      {},
      {
        checkout: { trials, options: { [PRICE]: { trialDays: 7 } } },
        sheet: { trials, trialDays: { [PRICE]: 7 } },
      },
    );
    await t.web();
    expect(await t.app()).toMatchObject({ ok: true, intentType: 'setup' });
    expect(t.fake.sessions[0]?.metadata['trialPriceId'] ?? '').toBe('');
    expect(await trials.claim(UID, PRICE, 'claim_test')).toBe(false);
  });

  it('gives back the claim it took from Checkout when Stripe rejects the sheet create', async () => {
    const trials = createMemoryTrialStore();
    const t = setup(
      {},
      {
        checkout: { trials, options: { [PRICE]: { trialDays: 7 } } },
        sheet: { trials, trialDays: { [PRICE]: 7 } },
      },
    );
    await t.web();
    (t.sheetClient.subscriptions as { create: unknown }).create = () =>
      Promise.reject(Object.assign(new Error('bad request'), { statusCode: 400 }));
    expect(await t.app()).toMatchObject({ ok: false, code: 'upstream_rejected' });
    expect(await trials.claim(UID, PRICE, 'claim_next')).toBe(true);
  });
});

describe('the payment sheet first, then Checkout', () => {
  it('refuses Checkout with payment_pending while the payment in the app is unpaid', async () => {
    const t = setup();
    await t.app();
    expect(await t.web()).toEqual({ ok: false, code: 'payment_pending' });
    expect(t.fake.sessions).toEqual([]);
    expect((await t.app()).ok).toBe(true); // the sheet reuses it
    expect(t.incomplete()).toHaveLength(1);
  });

  it('lets Checkout sell again once Stripe has expired the unpaid subscription after 23 hours', async () => {
    const t = setup();
    await t.app();
    t.later(22 * HOUR);
    expect((await t.web()).ok).toBe(false);
    t.later(HOUR);
    t.expireUnpaid();
    expect((await t.web()).ok).toBe(true);
    expect(t.incomplete()).toEqual([]);
  });

  it('refuses both once the payment in the app succeeded', async () => {
    const t = setup();
    await t.app();
    const [paid] = t.fake.subscriptions;
    if (paid !== undefined) paid.status = 'active';
    expect(await t.web()).toEqual({ ok: false, code: 'already_subscribed', status: 'active' });
    expect(await t.app()).toEqual({ ok: false, code: 'already_subscribed' });
  });
});

describe('a list or an expiry that fails', () => {
  it.each([
    ['listing the sessions', { failList: new Error('down') }],
    ['listing the subscriptions', { failSubscriptions: new Error('down') }],
  ])('%s fails: neither surface hands out anything', async (_name, options) => {
    const t = setup(options);
    await t.store.putIfAbsent(UID, CUSTOMER);
    expect(await t.app()).toEqual({ ok: false, code: 'upstream_error' });
    expect(await t.web()).toEqual({ ok: false, code: 'upstream_error' });
    expect(t.fake.open()).toEqual([]);
    expect(t.fake.subscriptions).toEqual([]);
  });

  it('expiring fails: the sheet hands out nothing and makes no subscription', async () => {
    const t = setup({ failExpire: new Error('down') });
    await t.web();
    expect(await t.app()).toEqual({ ok: false, code: 'upstream_error' });
    expect(t.fake.subscriptions).toEqual([]);
  });

  /** Fails the n-th list of sessions that the sheet itself makes. */
  const failingList = (t: ReturnType<typeof setup>, nth: number) => {
    let reads = 0;
    const { sessions } = t.fake.client.checkout;
    const list: typeof sessions.list = (params) => sessions.list(params);
    return createSubscriptionSheet({
      stripe: {
        ...t.sheetClient,
        checkout: {
          sessions: {
            ...t.sheetClient.checkout.sessions,
            list: (params) => {
              reads += 1;
              return reads === nth ? Promise.reject(new Error('down')) : list(params);
            },
          },
        },
      },
      store: t.store,
      prices: { [PRICE]: 'subscription' },
      sleep: () => Promise.resolve(),
    });
  };

  it('the read after the subscription was made fails: no secret is handed out', async () => {
    const t = setup();
    const sheet = failingList(t, 2);
    expect(await sheet({ uid: UID, priceId: PRICE })).toEqual({
      ok: false,
      code: 'upstream_error',
    });
  });

  it('Checkout expires its session when an unpaid payment of the sheet appears after it was made', async () => {
    const t = setup({
      pause: (call) => {
        if (call === 'sessions.create') {
          t.fake.subscriptions.push({ id: 'sub_meanwhile', status: 'incomplete' });
        }
        return Promise.resolve();
      },
    });
    expect(await t.web()).toEqual({ ok: false, code: 'payment_pending' });
    expect(t.fake.open()).toEqual([]);
  });
});

describe('both surfaces at the same time', () => {
  /** Lets concurrent calls take turns in a different, repeatable order for each seed. */
  const shuffled = (seed: number): ((call: string) => Promise<void>) => {
    let state = seed;
    return async () => {
      state = (state * 1103515245 + 12345) % 2147483648;
      for (let i = (state >> 16) % 7; i > 0; i -= 1) await Promise.resolve();
    };
  };

  it('never leave two things the buyer can pay, whichever order the calls run in', async () => {
    let handedOut = 0;
    for (let seed = 1; seed <= 600; seed += 1) {
      const t = setup({ pause: shuffled(seed) });
      await t.store.putIfAbsent(UID, CUSTOMER);
      const start = [t.web, t.app];
      if (seed % 2 === 0) start.reverse();
      const first = start[0]?.();
      for (let i = seed % 29; i > 0; i -= 1) await Promise.resolve();
      const results = await Promise.all([first, start[1]?.(), t.web()]);
      // what the buyer was given and can still pay
      let payable = 0;
      for (const session of t.fake.open()) {
        if (results.some((r) => r?.ok === true && 'url' in r && r.url === session.url))
          payable += 1;
      }
      const secrets = new Set(
        results.flatMap((r) => (r?.ok === true && 'clientSecret' in r ? [r.clientSecret] : [])),
      );
      payable += secrets.size;
      handedOut += payable;
      expect(payable, String(seed)).toBeLessThanOrEqual(1);
    }
    expect(handedOut).toBeGreaterThan(200);
  });
});
