import { beforeEach, describe, expect, it, vi } from 'vitest';
import { STRIPE_API_VERSION, createStripeClient } from '../src/checkout/stripe-client.js';
import { resetSdk, sdk } from './support/fake-stripe-sdk.js';

vi.mock('stripe', async () => ({
  default: (await import('./support/fake-stripe-sdk.js')).FakeStripe,
}));

// Key-shaped values are built at run time so that no file contains one.
const TEST_KEY = 'sk_' + 'test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';

beforeEach(resetSdk);

describe('createStripeClient: the calls made through the SDK', () => {
  it('builds the SDK client with the key, the pinned API version and two network retries', () => {
    createStripeClient(TEST_KEY);
    expect(sdk.constructed).toEqual([
      [TEST_KEY, { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 2, timeout: 10_000 }],
    ]);
  });

  it('passes the customer params and the idempotency key to customers.create unchanged', async () => {
    const create = vi.fn().mockResolvedValue({ id: 'cus_fake1' });
    sdk.resources['customers'] = { create };
    const client = createStripeClient(TEST_KEY);
    const params = { metadata: { firebaseUid: 'uid-1' } };
    const result = await client.customers.create(params, { idempotencyKey: 'key-1' });
    expect(result).toEqual({ id: 'cus_fake1' });
    expect(create).toHaveBeenCalledWith(params, { idempotencyKey: 'key-1' });
  });

  it('sends a copy of each line item to checkout.sessions.create and the other params as they are', async () => {
    const create = vi
      .fn()
      .mockResolvedValue({ id: 'cs_test_1', url: 'https://x.test/', livemode: false });
    sdk.resources['checkout'] = { sessions: { create } };
    const client = createStripeClient(TEST_KEY);
    const item = { price: 'price_fake1', quantity: 1 };
    const params = {
      mode: 'payment' as const,
      customer: 'cus_fake1',
      line_items: [item],
      success_url: 'https://app.example.test/ok',
      cancel_url: 'https://app.example.test/no',
      metadata: { firebaseUid: 'uid-1' },
    };
    const result = await client.checkout.sessions.create(params);
    expect(result).toEqual({ id: 'cs_test_1', url: 'https://x.test/', livemode: false });
    const sent = create.mock.calls[0]?.[0] as typeof params;
    expect(sent).toEqual(params);
    expect(sent.line_items[0]).toEqual(item);
    expect(sent.line_items[0]).not.toBe(item);
    expect(sent.line_items).not.toBe(params.line_items);
  });

  it('lets a Stripe error through untouched', async () => {
    const failure = new Error('stripe says no');
    sdk.resources['customers'] = { create: vi.fn().mockRejectedValue(failure) };
    const client = createStripeClient(TEST_KEY);
    await expect(client.customers.create({ metadata: {} }, { idempotencyKey: 'k' })).rejects.toBe(
      failure,
    );
  });
});
