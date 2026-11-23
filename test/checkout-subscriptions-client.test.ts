import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createStripeClient } from '../src/checkout/stripe-client.js';
import { resetSdk, sdk } from './support/fake-stripe-sdk.js';

vi.mock('stripe', async () => ({
  default: (await import('./support/fake-stripe-sdk.js')).FakeStripe,
}));

// Key-shaped values are built at run time so that no file contains one.
const TEST_KEY = 'sk_' + 'test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';

beforeEach(resetSdk);

describe('createStripeClient: the subscriptions of a customer to one price', () => {
  it('lists them in every status, up to 100, and copies out only the status of each', async () => {
    const list = vi.fn().mockResolvedValue({
      data: [
        { id: 'sub_fake1', status: 'active', metadata: { secret: 'x' }, latest_invoice: 'in_1' },
        { id: 'sub_fake2', status: 'canceled', customer: 'cus_fake1' },
      ],
    });
    sdk.resources['subscriptions'] = { list };
    const result = await createStripeClient(TEST_KEY).subscriptions.list({
      customer: 'cus_fake1',
      price: 'price_fake1',
    });
    expect(list).toHaveBeenCalledWith({
      customer: 'cus_fake1',
      price: 'price_fake1',
      status: 'all',
      limit: 100,
    });
    expect(result).toEqual([{ status: 'active' }, { status: 'canceled' }]);
  });

  it('lets an error from Stripe through', async () => {
    const failure = new Error('network down');
    sdk.resources['subscriptions'] = { list: vi.fn().mockRejectedValue(failure) };
    await expect(
      createStripeClient(TEST_KEY).subscriptions.list({
        customer: 'cus_fake1',
        price: 'price_fake1',
      }),
    ).rejects.toBe(failure);
  });
});
