import { describe, expect, it } from 'vitest';
import { oneSession } from '../src/checkout/one-session.js';
import type {
  CheckoutSessionParams,
  CheckoutSessionSummary,
  StripeClient,
} from '../src/checkout/types.js';

const PRICE = 'price_sub1';

/** What Stripe shows after the create call has failed, and how that call failed. */
function setup(
  failure: Error,
  after: (params: CheckoutSessionParams) => {
    sessions?: CheckoutSessionSummary[];
    subscriptions?: { id: string; status: string }[];
  },
  openBefore: CheckoutSessionSummary[] = [],
) {
  const state = {
    sessions: openBefore,
    subscriptions: [] as { id: string; status: string }[],
  };
  const released: string[] = [];
  const claimed: string[] = [];
  const stripe: StripeClient = {
    subscriptions: { list: () => Promise.resolve(state.subscriptions) },
    customers: { create: () => Promise.resolve({ id: 'cus_test_1' }) },
    checkout: {
      sessions: {
        create: (params) => {
          const next = after(params);
          state.sessions = next.sessions ?? [];
          state.subscriptions = next.subscriptions ?? [];
          return Promise.reject(failure);
        },
        list: () => Promise.resolve(state.sessions),
        expire: () => Promise.resolve({}),
        update: () => Promise.resolve({}),
      },
    },
  };
  const run = () =>
    oneSession({
      stripe,
      customer: 'cus_test_1',
      newCustomer: false,
      uid: 'user_1',
      priceId: PRICE,
      params: {
        mode: 'subscription',
        customer: 'cus_test_1',
        line_items: [{ price: PRICE, quantity: 1 }],
        metadata: { firebaseUid: 'user_1' },
      },
      trial: {
        days: 7,
        claim: (id) => {
          claimed.push(id);
          return Promise.resolve(true);
        },
        release: (id) => {
          released.push(id);
          return Promise.resolve();
        },
      },
      now: () => 1_000_000_000_000,
      sleep: () => Promise.resolve(),
    });
  return { run, released, claimed };
}

const conflict = Object.assign(new Error('key in use'), { statusCode: 409 });
const rejected = Object.assign(new Error('bad request'), { statusCode: 400 });
const lost = Object.assign(new Error('connection lost'), { type: 'StripeConnectionError' });
const limited = Object.assign(new Error('rate limited'), { statusCode: 429 });

const session = (
  params: CheckoutSessionParams,
  metadata: Record<string, string>,
): CheckoutSessionSummary => ({
  id: 'cs_test_1',
  status: 'open',
  url: 'https://checkout.example/pay',
  livemode: false,
  created: 1_000_000_000,
  subscription: null,
  metadata: {
    kitPriceId: PRICE,
    kitRequest: params.metadata['kitRequest'] ?? '',
    ...metadata,
  },
});

describe('the free trial claim of a call whose session was not made', () => {
  it('is released when Stripe rejects the request and the user turns out to hold the price', async () => {
    const t = setup(rejected, () => ({ subscriptions: [{ id: 'sub_1', status: 'active' }] }));
    expect(await t.run()).toEqual({ refused: 'already_subscribed', status: 'active' });
    expect(t.released).toEqual(t.claimed);
    expect(t.released).toHaveLength(1);
  });

  it('is released when Stripe rejects the request and a payment is waiting', async () => {
    const t = setup(rejected, () => ({ subscriptions: [{ id: 'sub_1', status: 'incomplete' }] }));
    expect(await t.run()).toEqual({ refused: 'payment_pending' });
    expect(t.released).toEqual(t.claimed);
  });

  it('is released when the session handed out carries the claim of another call', async () => {
    const t = setup(rejected, (params) => ({
      sessions: [session(params, { trialPriceId: PRICE, trialClaimId: 'claim_of_another_call' })],
    }));
    expect(await t.run()).toMatchObject({ reused: true });
    expect(t.released).toEqual(t.claimed);
    expect(t.released).toHaveLength(1);
  });

  it('is kept when the key is in use: the other call may still make the session', async () => {
    const t = setup(conflict, () => ({ subscriptions: [{ id: 'sub_1', status: 'active' }] }));
    expect(await t.run()).toEqual({ refused: 'already_subscribed', status: 'active' });
    expect(t.released).toEqual([]);
  });

  it('is kept when the session handed out carries this very claim', async () => {
    const t = setup(conflict, (params) => ({
      sessions: [
        session(params, {
          trialPriceId: PRICE,
          trialClaimId: params.metadata['trialClaimId'] ?? 'missing',
        }),
      ],
    }));
    expect(await t.run()).toMatchObject({ reused: true });
    expect(t.claimed).toHaveLength(1);
    expect(t.released).toEqual([]);
  });

  it('is kept when the connection is lost and nothing shows yet', async () => {
    const t = setup(lost, () => ({}));
    await expect(t.run()).rejects.toThrow('connection lost');
    expect(t.released).toEqual([]);
  });

  it('is released when Stripe rejects the request and nothing else is there', async () => {
    const t = setup(rejected, () => ({}));
    await expect(t.run()).rejects.toThrow('bad request');
    expect([...new Set(t.released)]).toEqual(t.claimed);
  });

  it('is released when an object the create call names is missing: nothing was made', async () => {
    for (const statusCode of [400, 404]) {
      const missing = Object.assign(new Error('no such price'), {
        statusCode,
        code: 'resource_missing',
      });
      const t = setup(missing, () => ({}));
      await expect(t.run()).rejects.toThrow('no such price');
      expect([...new Set(t.released)]).toEqual(t.claimed);
    }
  });

  it('keeps the claim of a replaced session after a lost connection, and releases it after a rejection', async () => {
    const old = (params: CheckoutSessionParams) =>
      session(params, {
        kitRequest: 'another request',
        trialPriceId: PRICE,
        trialClaimId: 'claim_old',
      });
    for (const [failure, released] of [
      [lost, []],
      [rejected, ['claim_old']],
    ] as const) {
      const before = old({ mode: 'subscription', metadata: {} } as never);
      const t = setup(failure, () => ({}), [{ ...before, created: 900_000_000 }]);
      await expect(t.run()).rejects.toThrow(failure.message);
      expect([...new Set(t.released)]).toEqual(released);
    }
  });

  it('is kept after a rate limit: an earlier try of the same call may have made the session', async () => {
    const t = setup(limited, () => ({ subscriptions: [{ id: 'sub_1', status: 'active' }] }));
    expect(await t.run()).toEqual({ refused: 'already_subscribed', status: 'active' });
    expect(t.claimed).toHaveLength(1);
    expect(t.released).toEqual([]);
  });

  it('is kept when Stripe may have made the session: a lost connection is not a refusal', async () => {
    const t = setup(lost, () => ({ subscriptions: [{ id: 'sub_1', status: 'active' }] }));
    expect(await t.run()).toEqual({ refused: 'already_subscribed', status: 'active' });
    expect(t.claimed).toHaveLength(1);
    expect(t.released).toEqual([]);
  });
});
