import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createInvoiceStripeClient } from '../src/invoices/stripe-client.js';
import { resetSdk, sdk } from './support/fake-stripe-sdk.js';

vi.mock('stripe', async () => ({
  default: (await import('./support/fake-stripe-sdk.js')).FakeStripe,
}));

// Key-shaped values are built at run time so that no file contains one.
const TEST_KEY = 'sk_' + 'test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';

beforeEach(resetSdk);

const invoice = (over: Record<string, unknown> = {}) => ({
  id: 'in_fake1',
  status: 'paid',
  amount_due: 1200,
  amount_paid: 1200,
  currency: 'gbp',
  livemode: false,
  created: 1_800_000_000,
  customer: 'cus_fake1',
  parent: {
    subscription_details: { subscription: 'sub_fake1', metadata: { firebaseUid: 'uid-1' } },
  },
  customer_email: 'must-not-travel@example.test',
  ...over,
});

describe('createInvoiceStripeClient: the calls made through the SDK', () => {
  it('retrieves an invoice by id and copies out only the fields the handlers read', async () => {
    const retrieve = vi.fn().mockResolvedValue(invoice());
    sdk.resources['invoices'] = { retrieve };
    const result = await createInvoiceStripeClient(TEST_KEY).invoices.retrieve('in_fake1');
    expect(retrieve).toHaveBeenCalledWith('in_fake1');
    expect(result).toEqual({
      id: 'in_fake1',
      status: 'paid',
      amount_due: 1200,
      amount_paid: 1200,
      currency: 'gbp',
      livemode: false,
      created: 1_800_000_000,
      customer: 'cus_fake1',
      subscription: 'sub_fake1',
      subscription_metadata: { firebaseUid: 'uid-1' },
    });
  });

  it('reads the customer and subscription ids from objects, and null when they are missing', async () => {
    const retrieve = vi
      .fn()
      .mockResolvedValueOnce(
        invoice({
          customer: { id: 'cus_fake2' },
          parent: { subscription_details: { subscription: { id: 'sub_fake2' }, metadata: null } },
        }),
      )
      .mockResolvedValueOnce(invoice({ customer: null, parent: null }))
      .mockResolvedValueOnce(invoice({ parent: { subscription_details: null } }));
    sdk.resources['invoices'] = { retrieve };
    const client = createInvoiceStripeClient(TEST_KEY);
    expect(await client.invoices.retrieve('a')).toMatchObject({
      customer: 'cus_fake2',
      subscription: 'sub_fake2',
      subscription_metadata: null,
    });
    expect(await client.invoices.retrieve('b')).toMatchObject({
      customer: null,
      subscription: null,
      subscription_metadata: null,
    });
    expect(await client.invoices.retrieve('c')).toMatchObject({
      subscription: null,
      subscription_metadata: null,
    });
  });

  it('creates an upcoming invoice preview for the subscription only, and copies it out the same way', async () => {
    const createPreview = vi.fn().mockResolvedValue(invoice({ id: 'in_preview' }));
    sdk.resources['invoices'] = { createPreview };
    const result = await createInvoiceStripeClient(TEST_KEY).invoices.createPreview?.({
      subscription: 'sub_fake1',
    });
    expect(createPreview).toHaveBeenCalledWith({ subscription: 'sub_fake1' });
    expect(result).toMatchObject({ id: 'in_preview', subscription: 'sub_fake1' });
    expect(result).not.toHaveProperty('customer_email');
  });
});
