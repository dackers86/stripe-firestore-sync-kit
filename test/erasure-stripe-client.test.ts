import { beforeEach, describe, expect, it, vi } from 'vitest';
import { STRIPE_API_VERSION } from '../src/checkout/stripe-client.js';
import { createErasureStripeClient } from '../src/erasure/stripe-client.js';
import { CustomerSearchUnavailableError } from '../src/erasure/search-unavailable.js';
import { resetSdk, sdk } from './support/fake-stripe-sdk.js';

vi.mock('stripe', async () => ({
  default: (await import('./support/fake-stripe-sdk.js')).FakeStripe,
}));

// Key-shaped values are built at run time so that no file contains one.
const TEST_KEY = 'sk_' + 'test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';
const PUBLISHABLE_KEY = 'pk_' + 'live_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';

beforeEach(resetSdk);

describe('createErasureStripeClient', () => {
  it('refuses publishable and malformed keys before a client exists, without echoing them', () => {
    for (const key of [PUBLISHABLE_KEY, '', undefined, 42, 'sk_test_', TEST_KEY + ' ']) {
      let message = '';
      try {
        createErasureStripeClient(key);
      } catch (e) {
        message = e instanceof Error ? e.message : '';
      }
      expect(message, String(key)).toContain('secret or restricted key');
      if (typeof key === 'string' && key.length > 8) expect(message).not.toContain(key);
    }
    expect(sdk.constructed).toEqual([]);
  });

  it('builds the SDK client with the key, the pinned API version and two network retries, and makes no call', () => {
    createErasureStripeClient(TEST_KEY);
    expect(sdk.constructed).toEqual([
      [TEST_KEY, { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 2 }],
    ]);
  });

  it('deletes the customer and answers the id and the deleted flag only', async () => {
    const del = vi
      .fn()
      .mockResolvedValue({ id: 'cus_fake1', object: 'customer', deleted: true, extra: 'x' });
    sdk.resources['customers'] = { del };
    const client = createErasureStripeClient(TEST_KEY);
    expect(await client.customers.del('cus_fake1')).toEqual({ id: 'cus_fake1', deleted: true });
    expect(del).toHaveBeenCalledWith('cus_fake1');
  });

  it('passes the deleted flag through as Stripe answers it', async () => {
    sdk.resources['customers'] = {
      del: vi.fn().mockResolvedValue({ id: 'cus_fake1', deleted: false }),
    };
    expect(await createErasureStripeClient(TEST_KEY).customers.del('cus_fake1')).toEqual({
      id: 'cus_fake1',
      deleted: false,
    });
  });

  it('counts a customer that Stripe no longer has as deleted, and rejects for any other failure', async () => {
    const del = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error('No such customer'), { code: 'resource_missing' }),
      )
      .mockRejectedValueOnce(Object.assign(new Error('rate limited'), { code: 'rate_limit' }));
    sdk.resources['customers'] = { del };
    const client = createErasureStripeClient(TEST_KEY);
    expect(await client.customers.del('cus_gone1')).toEqual({ id: 'cus_gone1', deleted: true });
    await expect(client.customers.del('cus_x1')).rejects.toThrow('rate limited');
  });
});

describe('createErasureStripeClient: the calls that end billing', () => {
  const list = (items: unknown[]) =>
    vi.fn(() => ({ autoPagingToArray: () => Promise.resolve(items) }));

  it('cancels a subscription and a schedule at once, with no final invoice and no proration', async () => {
    const subscription = vi.fn().mockResolvedValue({});
    const schedule = vi.fn().mockResolvedValue({});
    sdk.resources['subscriptions'] = { cancel: subscription };
    sdk.resources['subscriptionSchedules'] = { cancel: schedule };
    const client = createErasureStripeClient(TEST_KEY);
    await client.subscriptions.cancel('sub_1');
    await client.subscriptionSchedules.cancel('sub_sched_1');
    const atOnce = { invoice_now: false, prorate: false };
    expect(subscription).toHaveBeenCalledWith('sub_1', atOnce);
    expect(schedule).toHaveBeenCalledWith('sub_sched_1', atOnce);
  });

  it('lists the subscriptions of every status and the schedules of the customer, all pages', async () => {
    const subscriptions = list([{ id: 'sub_1', status: 'paused', extra: 'x' }]);
    const schedules = list([{ id: 'sub_sched_1', status: 'active', extra: 'x' }]);
    sdk.resources['subscriptions'] = { list: subscriptions };
    sdk.resources['subscriptionSchedules'] = { list: schedules };
    const client = createErasureStripeClient(TEST_KEY);
    expect(await client.subscriptions.list({ customer: 'cus_1' })).toEqual([
      { id: 'sub_1', status: 'paused' },
    ]);
    expect(await client.subscriptionSchedules.list({ customer: 'cus_1' })).toEqual([
      { id: 'sub_sched_1', status: 'active' },
    ]);
    expect(subscriptions).toHaveBeenCalledWith({ customer: 'cus_1', status: 'all', limit: 100 });
    expect(schedules).toHaveBeenCalledWith({ customer: 'cus_1', limit: 100 });
  });

  it('refuses a list that is too long to read in full', async () => {
    const full = Array.from({ length: 10_000 }, (_, i) => ({
      id: `sub_${String(i)}`,
      status: 'active',
    }));
    sdk.resources['subscriptions'] = { list: list(full) };
    await expect(
      createErasureStripeClient(TEST_KEY).subscriptions.list({ customer: 'cus_1' }),
    ).rejects.toThrow('too long');
  });

  it('says whether a customer is deleted, and rejects for one that Stripe does not know', async () => {
    const retrieve = vi
      .fn()
      .mockResolvedValueOnce({ id: 'cus_1' })
      .mockResolvedValueOnce({ id: 'cus_2', deleted: true })
      .mockRejectedValueOnce(
        Object.assign(new Error('No such customer'), { code: 'resource_missing' }),
      );
    sdk.resources['customers'] = { retrieve };
    const client = createErasureStripeClient(TEST_KEY);
    expect(await client.customers.retrieve('cus_1')).toEqual({ deleted: false, metadata: {} });
    expect(await client.customers.retrieve('cus_2')).toEqual({ deleted: true });
    await expect(client.customers.retrieve('cus_3')).rejects.toThrow('No such customer');
  });

  it('searches the customers by the user id in the metadata, all pages, and answers ids with their text metadata only', async () => {
    const search = list([
      { id: 'cus_1', email: 'x', metadata: { firebaseUid: 'user-1' } },
      { id: 'cus_2', email: 'y', metadata: { firebaseUid: 'user-1' } },
    ]);
    sdk.resources['customers'] = { search };
    const client = createErasureStripeClient(TEST_KEY);
    expect(await client.customers.findByFirebaseUid?.('user-1')).toEqual([
      { id: 'cus_1', metadata: { firebaseUid: 'user-1' } },
      { id: 'cus_2', metadata: { firebaseUid: 'user-1' } },
    ]);
    expect(search).toHaveBeenCalledWith({ query: 'metadata["firebaseUid"]:"user-1"', limit: 100 });
  });

  it('keeps only customers whose metadata is exactly the user id, because the search ignores case', async () => {
    sdk.resources['customers'] = {
      search: list([
        { id: 'cus_exact1', metadata: { firebaseUid: 'AbC1' } },
        { id: 'cus_case1', metadata: { firebaseUid: 'abc1' } },
        { id: 'cus_words1', metadata: { firebaseUid: 'AbC1 extra' } },
        { id: 'cus_none1', metadata: {} },
        { id: 'cus_nometa1' },
      ]),
    };
    expect(await createErasureStripeClient(TEST_KEY).customers.findByFirebaseUid?.('AbC1')).toEqual(
      [{ id: 'cus_exact1', metadata: { firebaseUid: 'AbC1' } }],
    );
  });

  it('puts a backslash before a quote or a backslash in the user id, so the user id cannot change the query', async () => {
    const search = list([]);
    sdk.resources['customers'] = { search };
    await createErasureStripeClient(TEST_KEY).customers.findByFirebaseUid?.('a"b\\c" OR x:"y');
    expect(search).toHaveBeenCalledWith({
      query: 'metadata["firebaseUid"]:"a\\"b\\\\c\\" OR x:\\"y"',
      limit: 100,
    });
  });
});

describe('createErasureStripeClient: a customer search that Stripe refuses', () => {
  const refuse = (error: unknown) => {
    sdk.resources['customers'] = {
      search: vi.fn().mockReturnValue({ autoPagingToArray: () => Promise.reject(error as Error) }),
    };
    return createErasureStripeClient(TEST_KEY).customers.findByFirebaseUid?.('user-1');
  };
  const stripeError = (statusCode: number) => Object.assign(new Error('refused'), { statusCode });

  it('answers a refusal that cannot go away (400, 403, 404) as a search that is not available', async () => {
    for (const status of [400, 403, 404]) {
      await expect(refuse(stripeError(status)), String(status)).rejects.toBeInstanceOf(
        CustomerSearchUnavailableError,
      );
    }
  });

  it('lets a temporary fault through as it is: rate limit, server error, no answer, an authentication failure', async () => {
    for (const error of [
      stripeError(429),
      stripeError(500),
      stripeError(401),
      new Error('socket hang up'),
    ]) {
      const caught: unknown = await Promise.resolve(refuse(error)).catch((e: unknown) => e);
      expect(caught).toBe(error);
    }
  });
});
