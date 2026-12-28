import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createStripeClient } from '../src/checkout/stripe-client.js';
import { createPaymentSheetStripeClient } from '../src/payment-sheet/stripe-client.js';
import { createSubscriptionSheetStripeClient } from '../src/payment-sheet/subscription-stripe-client.js';
import { resetSdk, sdk } from './support/fake-stripe-sdk.js';

vi.mock('stripe', async () => ({
  default: (await import('./support/fake-stripe-sdk.js')).FakeStripe,
}));

// Key-shaped values are built at run time so that no file contains one.
const TEST_KEY = 'sk_' + 'test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';

beforeEach(resetSdk);

describe.each([
  ['checkout', createStripeClient],
  ['payment sheet', createPaymentSheetStripeClient],
  ['subscription sheet', createSubscriptionSheetStripeClient],
])('the customer search of the %s client', (_name, make) => {
  it('sends the query and limit, and keeps only the id, the metadata and whether there is more', async () => {
    const search = vi.fn().mockResolvedValue({
      data: [
        {
          id: 'cus_fake1',
          metadata: { firebaseUid: 'uid-1' },
          email: 'must-not-travel@example.test',
        },
      ],
      has_more: true,
    });
    sdk.resources['customers'] = { search };
    const result = await make(TEST_KEY).customers.search?.({
      query: "metadata['a']:'b'",
      limit: 10,
    });
    expect(search).toHaveBeenCalledWith({ query: "metadata['a']:'b'", limit: 10 });
    expect(result).toEqual({
      customers: [{ id: 'cus_fake1', metadata: { firebaseUid: 'uid-1' } }],
      hasMore: true,
    });
  });
});
