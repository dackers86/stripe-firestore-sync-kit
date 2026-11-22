import { beforeEach, describe, expect, it, vi } from 'vitest';
import { STRIPE_API_VERSION } from '../src/checkout/stripe-client.js';
import { createErasureStripeClient } from '../src/erasure/stripe-client.js';
import { resetSdk, sdk } from './support/fake-stripe-sdk.js';

vi.mock('stripe', async () => ({
  default: (await import('./support/fake-stripe-sdk.js')).FakeStripe,
}));

// Key-shaped values are built at run time so that no file contains one.
const TEST_KEY = 'sk_' + 'test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';
const LIVE_KEY = 'sk_' + 'live_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';
const RESTRICTED_KEY = 'rk_' + 'test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';

beforeEach(resetSdk);

describe('createErasureStripeClient', () => {
  it('refuses live, restricted and malformed keys before a client exists, without echoing them', () => {
    for (const key of [LIVE_KEY, RESTRICTED_KEY, '', undefined, 42, 'sk_test_', TEST_KEY + ' ']) {
      let message = '';
      try {
        createErasureStripeClient(key);
      } catch (e) {
        message = e instanceof Error ? e.message : '';
      }
      expect(message, String(key)).toContain('test-mode secret key');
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
