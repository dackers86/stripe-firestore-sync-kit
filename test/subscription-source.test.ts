import { describe, expect, it } from 'vitest';
import {
  createStripeSubscriptionSource,
  createSubscriptionSource,
  toSnapshot,
  type RetrievedSubscription,
} from '../src/subscriptions/stripe-source.js';

const TEST_KEY = 'sk_' + 'test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';
const PUBLISHABLE_KEY = 'pk_' + 'live_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';

const sub = (over: Partial<RetrievedSubscription> = {}): RetrievedSubscription => ({
  id: 'sub_test_1',
  status: 'active',
  livemode: false,
  cancel_at_period_end: false,
  metadata: { firebaseUid: 'user_1' },
  customer: { id: 'cus_test_1', metadata: {} },
  items: { data: [{ current_period_end: 1_800_000_000, price: { id: 'price_test_1' } }] },
  ...over,
});

describe('toSnapshot', () => {
  it('keeps the id, customer, status, prices, latest period end, cancel flag and mode', () => {
    expect(toSnapshot(sub())).toEqual({
      id: 'sub_test_1',
      customerId: 'cus_test_1',
      customerMetadata: {},
      uid: 'user_1',
      status: 'active',
      priceIds: ['price_test_1'],
      currentPeriodEnd: 1_800_000_000,
      cancelAtPeriodEnd: false,
      cancelAt: null,
      canceledAt: null,
      items: [{ priceId: 'price_test_1', quantity: null }],
      pauseCollection: null,
      requiresAttention: null,
      trialEnd: null,
      created: null,
      livemode: false,
    });
  });

  it('keeps cancel_at and canceled_at when the flag stays false, as after a cancellation in the customer portal', () => {
    const snapshot = toSnapshot(
      sub({ cancel_at_period_end: false, cancel_at: 1_801_010_611, canceled_at: 1_798_332_233 }),
    );
    expect(snapshot.cancelAtPeriodEnd).toBe(false);
    expect(snapshot.cancelAt).toBe(1_801_010_611);
    expect(snapshot.canceledAt).toBe(1_798_332_233);
  });

  it('reads an absent or null cancel_at and canceled_at as null', () => {
    expect(toSnapshot(sub({ cancel_at: null, canceled_at: null })).cancelAt).toBeNull();
    expect(toSnapshot(sub()).canceledAt).toBeNull();
  });

  it('takes the latest period end over several items and null when there are none', () => {
    const two = sub({
      items: {
        data: [
          { current_period_end: 100, price: { id: 'price_a' } },
          { current_period_end: 300, price: { id: 'price_b' } },
        ],
      },
    });
    expect(toSnapshot(two).currentPeriodEnd).toBe(300);
    expect(toSnapshot(two).priceIds).toEqual(['price_a', 'price_b']);
    expect(toSnapshot(sub({ items: { data: [] } })).currentPeriodEnd).toBeNull();
  });

  it('reads the user id from the subscription first, then from the expanded customer, else leaves it absent', () => {
    expect(
      toSnapshot(
        sub({
          metadata: {},
          customer: { id: 'cus_1', metadata: { firebaseUid: 'from_customer' } },
        }),
      ).uid,
    ).toBe('from_customer');
    expect(
      toSnapshot(
        sub({
          metadata: { firebaseUid: 'a' },
          customer: { id: 'cus_1', metadata: { firebaseUid: 'b' } },
        }),
      ).uid,
    ).toBe('a');
    expect(toSnapshot(sub({ metadata: {}, customer: 'cus_1' })).uid).toBeUndefined();
    expect(
      toSnapshot(sub({ metadata: {}, customer: { id: 'cus_1', deleted: true } })).uid,
    ).toBeUndefined();
    expect(toSnapshot(sub({ metadata: { firebaseUid: 'has/slash' } })).uid).toBeUndefined();
  });

  it('accepts a customer given as an id', () => {
    expect(toSnapshot(sub({ customer: 'cus_plain' })).customerId).toBe('cus_plain');
  });
});

describe('createSubscriptionSource', () => {
  it('fetches with the customer expanded and returns the snapshot', async () => {
    const calls: { id: string; expand: string[] }[] = [];
    const source = createSubscriptionSource({
      subscriptions: {
        retrieve: (id, params) => {
          calls.push({ id, ...params });
          return Promise.resolve(sub());
        },
      },
    });
    expect((await source.retrieve('sub_test_1'))?.status).toBe('active');
    expect(calls).toEqual([{ id: 'sub_test_1', expand: ['customer'] }]);
  });

  it('answers null for a subscription Stripe does not know and throws any other error', async () => {
    const missing = createSubscriptionSource({
      subscriptions: {
        retrieve: () =>
          Promise.reject(Object.assign(new Error('no such'), { code: 'resource_missing' })),
      },
    });
    expect(await missing.retrieve('sub_x')).toBeNull();
    const notFound = createSubscriptionSource({
      subscriptions: {
        retrieve: () => Promise.reject(Object.assign(new Error('gone'), { statusCode: 404 })),
      },
    });
    expect(await notFound.retrieve('sub_x')).toBeNull();
    const down = createSubscriptionSource({
      subscriptions: { retrieve: () => Promise.reject(new Error('network')) },
    });
    await expect(down.retrieve('sub_x')).rejects.toThrow('network');
  });
});

describe('createStripeSubscriptionSource', () => {
  it('refuses a publishable or malformed key without echoing it, and accepts a test key without any request', () => {
    for (const key of [PUBLISHABLE_KEY, '', undefined, 42]) {
      let message = '';
      try {
        createStripeSubscriptionSource(key);
      } catch (e) {
        message = e instanceof Error ? e.message : '';
      }
      expect(message, String(key)).toContain('secret or restricted key');
      if (typeof key === 'string' && key.length > 8) expect(message).not.toContain(key);
    }
    expect(typeof createStripeSubscriptionSource(TEST_KEY).retrieve).toBe('function');
  });
});
