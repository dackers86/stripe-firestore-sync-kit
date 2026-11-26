import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createStripeClient } from '../src/checkout/stripe-client.js';
import { resetSdk, sdk } from './support/fake-stripe-sdk.js';

vi.mock('stripe', async () => ({
  default: (await import('./support/fake-stripe-sdk.js')).FakeStripe,
}));

// Key-shaped values are built at run time so that no file contains one.
const TEST_KEY = 'sk_' + 'test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';

beforeEach(resetSdk);

/** A list as the library returns it: all its pages are read through `autoPagingToArray`. */
const paged = (found: unknown[]) => {
  const autoPagingToArray = vi.fn().mockResolvedValue(found);
  return { list: vi.fn(() => ({ autoPagingToArray })), autoPagingToArray };
};
const asked = { customer: 'cus_fake1', price: 'price_fake1' };

describe('createStripeClient: the subscriptions of a customer to one price', () => {
  it('lists them in every status, every page, and copies out only the id and status of each', async () => {
    const subscriptions = paged([
      { id: 'sub_fake1', status: 'active', metadata: { secret: 'x' }, latest_invoice: 'in_1' },
      { id: 'sub_fake2', status: 'canceled', customer: 'cus_fake1' },
    ]);
    sdk.resources['subscriptions'] = subscriptions;
    const result = await createStripeClient(TEST_KEY).subscriptions.list(asked);
    expect(subscriptions.list).toHaveBeenCalledWith({ ...asked, status: 'all', limit: 100 });
    expect(subscriptions.autoPagingToArray).toHaveBeenCalledWith({ limit: 10_000 });
    expect(result).toEqual([
      { id: 'sub_fake1', status: 'active' },
      { id: 'sub_fake2', status: 'canceled' },
    ]);
  });

  it('lets an error from Stripe through', async () => {
    const failure = new Error('network down');
    sdk.resources['subscriptions'] = {
      list: () => ({ autoPagingToArray: () => Promise.reject(failure) }),
    };
    await expect(createStripeClient(TEST_KEY).subscriptions.list(asked)).rejects.toBe(failure);
  });
});

describe('createStripeClient: the Checkout Sessions of a customer', () => {
  const session = {
    id: 'cs_test_fake1',
    status: 'open',
    url: 'https://checkout.stripe.com/c/pay/cs_test_fake1',
    livemode: false,
    created: 5,
    metadata: { firebaseUid: 'user_1' },
    subscription: { id: 'sub_fake1' },
    customer_details: { email: 'x' },
  };

  it('lists every page and copies out only what the kit reads', async () => {
    const sessions = paged([session, { ...session, id: 'cs_2', subscription: null }]);
    sdk.resources['checkout'] = { sessions };
    const result = await createStripeClient(TEST_KEY).checkout.sessions.list({
      customer: 'cus_fake1',
    });
    expect(sessions.list).toHaveBeenCalledWith({ customer: 'cus_fake1', limit: 100 });
    expect(sessions.autoPagingToArray).toHaveBeenCalledWith({ limit: 10_000 });
    const { id, status, url, livemode, created, metadata } = session;
    const kept = { id, status, url, livemode, created, metadata, subscription: 'sub_fake1' };
    expect(result).toEqual([kept, { ...kept, id: 'cs_2', subscription: null }]);
  });

  it('refuses a list that is too long to read in full, for both lists', async () => {
    const long = Array.from({ length: 10_000 }, () => session);
    sdk.resources['checkout'] = { sessions: paged(long) };
    sdk.resources['subscriptions'] = paged(long);
    const client = createStripeClient(TEST_KEY);
    await expect(client.checkout.sessions.list({ customer: 'cus_fake1' })).rejects.toThrow(
      'too long',
    );
    await expect(client.subscriptions.list(asked)).rejects.toThrow('too long');
  });

  it('expires a session, changes its metadata and sends the idempotency key with a create', async () => {
    const sessions = {
      expire: vi.fn().mockResolvedValue({}),
      update: vi.fn().mockResolvedValue({}),
      create: vi.fn().mockResolvedValue({}),
    };
    sdk.resources['checkout'] = { sessions };
    const client = createStripeClient(TEST_KEY);
    await client.checkout.sessions.expire('cs_test_fake1');
    await client.checkout.sessions.update('cs_test_fake1', { metadata: { trialPriceId: '' } });
    await client.checkout.sessions.create({ line_items: [] } as never, { idempotencyKey: 'k' });
    expect(sessions.expire).toHaveBeenCalledWith('cs_test_fake1');
    expect(sessions.update).toHaveBeenCalledWith('cs_test_fake1', {
      metadata: { trialPriceId: '' },
    });
    expect(sessions.create).toHaveBeenCalledWith({ line_items: [] }, { idempotencyKey: 'k' });
  });
});
