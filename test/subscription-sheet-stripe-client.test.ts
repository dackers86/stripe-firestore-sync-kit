import { beforeEach, describe, expect, it, vi } from 'vitest';
import { STRIPE_API_VERSION } from '../src/checkout/stripe-client.js';
import { createSubscriptionSheetStripeClient } from '../src/payment-sheet/subscription-stripe-client.js';
import { resetSdk, sdk } from './support/fake-stripe-sdk.js';

vi.mock('stripe', async () => ({
  default: (await import('./support/fake-stripe-sdk.js')).FakeStripe,
}));

// Key-shaped values are built at run time so that no file contains one.
const TEST_KEY = 'sk_' + 'test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';
const PUBLISHABLE_KEY = 'pk_' + 'live_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';

beforeEach(resetSdk);

describe('createSubscriptionSheetStripeClient: the key', () => {
  it('refuses publishable and malformed keys before a client exists, without echoing them', () => {
    for (const key of [PUBLISHABLE_KEY, '', undefined, 42, 'sk_test_', TEST_KEY + ' ']) {
      let message = '';
      try {
        createSubscriptionSheetStripeClient(key);
      } catch (e) {
        message = e instanceof Error ? e.message : '';
      }
      expect(message, String(key)).toContain('secret or restricted key');
      if (typeof key === 'string' && key.length > 8) expect(message).not.toContain(key);
    }
    expect(sdk.constructed).toEqual([]);
  });

  it('builds the SDK client with the key, the pinned API version and two network retries, and makes no call', () => {
    createSubscriptionSheetStripeClient(TEST_KEY);
    expect(sdk.constructed).toEqual([
      [TEST_KEY, { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 2, timeout: 10_000 }],
    ]);
  });
});

describe('createSubscriptionSheetStripeClient: customers, prices and keys', () => {
  it('reads the email of a customer and sets only the email on an update', async () => {
    const retrieve = vi
      .fn()
      .mockResolvedValueOnce({ id: 'cus_fake1', email: 'a@example.test', name: 'x' })
      .mockResolvedValueOnce({ id: 'cus_fake2', deleted: true });
    const update = vi.fn().mockResolvedValue({ id: 'cus_fake1' });
    sdk.resources['customers'] = { retrieve, update };
    const client = createSubscriptionSheetStripeClient(TEST_KEY);
    expect(await client.customers.retrieve?.('cus_fake1')).toEqual({
      deleted: false,
      email: 'a@example.test',
    });
    expect(await client.customers.retrieve?.('cus_fake2')).toEqual({ deleted: true });
    await client.customers.update?.('cus_fake1', { email: 'b@example.test' });
    expect(update).toHaveBeenCalledWith('cus_fake1', { email: 'b@example.test' });
  });

  it('copies the billing and shipping address of a customer when it has them', async () => {
    const address = { line1: '1 Test Street', country: 'US' };
    const retrieve = vi
      .fn()
      .mockResolvedValue({ id: 'cus_fake1', email: null, address, shipping: { address } });
    sdk.resources['customers'] = { retrieve };
    const client = createSubscriptionSheetStripeClient(TEST_KEY);
    expect(await client.customers.retrieve?.('cus_fake1')).toEqual({
      deleted: false,
      email: null,
      address,
      shippingAddress: address,
    });
  });

  it('passes the customer params and the idempotency key unchanged', async () => {
    const create = vi.fn().mockResolvedValue({ id: 'cus_fake1' });
    sdk.resources['customers'] = { create };
    const params = { metadata: { firebaseUid: 'uid-1' } };
    await createSubscriptionSheetStripeClient(TEST_KEY).customers.create(params, {
      idempotencyKey: 'key-1',
    });
    expect(create).toHaveBeenCalledWith(params, { idempotencyKey: 'key-1' });
  });

  it('retrieves a price and copies only the fields the function reads, and answers null when Stripe has none', async () => {
    const retrieve = vi
      .fn()
      .mockResolvedValueOnce({
        id: 'price_fake1',
        active: true,
        livemode: false,
        currency: 'eur',
        unit_amount: 500,
        metadata: { note: 'x' },
        recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' },
      })
      .mockResolvedValueOnce({ id: 'price_fake2', active: false, livemode: false, recurring: null })
      .mockRejectedValueOnce(
        Object.assign(new Error('No such price'), { code: 'resource_missing' }),
      )
      .mockRejectedValueOnce(Object.assign(new Error('rate limited'), { code: 'rate_limit' }));
    sdk.resources['prices'] = { retrieve };
    const client = createSubscriptionSheetStripeClient(TEST_KEY);
    expect(await client.prices.retrieve('price_fake1')).toEqual({
      id: 'price_fake1',
      active: true,
      livemode: false,
      recurring: { usage_type: 'licensed' },
    });
    expect(await client.prices.retrieve('price_fake2')).toEqual({
      id: 'price_fake2',
      active: false,
      livemode: false,
      recurring: null,
    });
    expect(await client.prices.retrieve('price_gone1')).toBeNull();
    await expect(client.prices.retrieve('price_x1')).rejects.toThrow('rate limited');
  });

  it('creates the ephemeral key with the API version it was given, and answers the secret and the mode only', async () => {
    const create = vi
      .fn()
      .mockResolvedValue({ id: 'ephkey_1', secret: 'ek_test_fake1', livemode: false, expires: 1 });
    sdk.resources['ephemeralKeys'] = { create };
    const client = createSubscriptionSheetStripeClient(TEST_KEY);
    expect(
      await client.ephemeralKeys.create(
        { customer: 'cus_fake1' },
        { apiVersion: '2026-12-16.endive' },
      ),
    ).toEqual({ secret: 'ek_test_fake1', livemode: false });
    expect(create).toHaveBeenCalledWith(
      { customer: 'cus_fake1' },
      { apiVersion: '2026-12-16.endive' },
    );
  });
});
