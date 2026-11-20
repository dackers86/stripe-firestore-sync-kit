import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TAX_ID_LIST_LIMIT,
  createCustomerRecordsStripeClient,
} from '../src/customers/stripe-client.js';
import { createStripeEventsApi } from '../src/backfill/stripe-events.js';
import { createStripeSubscriptionSource } from '../src/subscriptions/stripe-source.js';
import { resetSdk, sdk } from './support/fake-stripe-sdk.js';

vi.mock('stripe', async () => ({
  default: (await import('./support/fake-stripe-sdk.js')).FakeStripe,
}));

// Key-shaped values are built at run time so that no file contains one.
const TEST_KEY = 'sk_' + 'test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';

beforeEach(resetSdk);

describe('createCustomerRecordsStripeClient: the calls made through the SDK', () => {
  it('retrieves a customer by id and keeps only the fields the records use', async () => {
    const retrieve = vi.fn().mockResolvedValue({
      id: 'cus_fake1',
      livemode: false,
      created: 1_800_000_000,
      metadata: { firebaseUid: 'uid-1' },
      tax_exempt: 'none',
      email: 'must-not-travel@example.test',
    });
    sdk.resources['customers'] = { retrieve };
    const result =
      await createCustomerRecordsStripeClient(TEST_KEY).customers.retrieve('cus_fake1');
    expect(retrieve).toHaveBeenCalledWith('cus_fake1');
    expect(result).toEqual({
      id: 'cus_fake1',
      livemode: false,
      created: 1_800_000_000,
      metadata: { firebaseUid: 'uid-1' },
      tax_exempt: 'none',
    });
  });

  it("lists a customer's tax IDs with the page limit and keeps only id, type and verification status", async () => {
    const listTaxIds = vi.fn().mockResolvedValue({
      data: [
        {
          id: 'txi_1',
          type: 'gb_vat',
          value: 'GB000000000',
          verification: { status: 'verified', verified_name: 'Secret Co' },
        },
        { id: 'txi_2', type: 'eu_vat', verification: null },
      ],
      has_more: true,
    });
    sdk.resources['customers'] = { listTaxIds };
    const result = await createCustomerRecordsStripeClient(TEST_KEY).taxIds?.list('cus_fake1');
    expect(listTaxIds).toHaveBeenCalledWith('cus_fake1', { limit: TAX_ID_LIST_LIMIT });
    expect(result).toEqual({
      data: [
        { id: 'txi_1', type: 'gb_vat', verification_status: 'verified' },
        { id: 'txi_2', type: 'eu_vat', verification_status: null },
      ],
      hasMore: true,
    });
    expect(JSON.stringify(result)).not.toContain('GB000000000');
  });
});

describe('createStripeSubscriptionSource: the call made through the SDK', () => {
  const sub = (customer: unknown) => ({
    id: 'sub_fake1',
    status: 'active',
    livemode: false,
    cancel_at_period_end: false,
    trial_end: null,
    metadata: {},
    customer,
    items: { data: [{ current_period_end: 1_800_086_400, price: { id: 'price_fake1' } }] },
  });

  it('retrieves the subscription with its customer expanded and reads the user id from the customer metadata', async () => {
    const retrieve = vi
      .fn()
      .mockResolvedValue(sub({ id: 'cus_fake1', metadata: { firebaseUid: 'uid-1' } }));
    sdk.resources['subscriptions'] = { retrieve };
    const result = await createStripeSubscriptionSource(TEST_KEY).retrieve('sub_fake1');
    expect(retrieve).toHaveBeenCalledWith('sub_fake1', { expand: ['customer'] });
    expect(result).toMatchObject({
      id: 'sub_fake1',
      customerId: 'cus_fake1',
      uid: 'uid-1',
      priceIds: ['price_fake1'],
    });
  });

  it('handles a customer id string and a deleted customer without reading metadata', async () => {
    const retrieve = vi
      .fn()
      .mockResolvedValueOnce(sub('cus_fake2'))
      .mockResolvedValueOnce(sub({ id: 'cus_gone', deleted: true }));
    sdk.resources['subscriptions'] = { retrieve };
    const source = createStripeSubscriptionSource(TEST_KEY);
    expect(await source.retrieve('a')).toMatchObject({ customerId: 'cus_fake2', uid: undefined });
    expect(await source.retrieve('b')).toMatchObject({ customerId: 'cus_gone', uid: undefined });
  });

  it('answers null for a subscription Stripe does not know and throws any other error', async () => {
    const other = new Error('network down');
    sdk.resources['subscriptions'] = {
      retrieve: vi
        .fn()
        .mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'resource_missing' }))
        .mockRejectedValueOnce(other),
    };
    const source = createStripeSubscriptionSource(TEST_KEY);
    expect(await source.retrieve('sub_none')).toBeNull();
    await expect(source.retrieve('sub_x')).rejects.toBe(other);
  });
});

describe('createStripeEventsApi: the call made through the SDK', () => {
  it('lists events with the types, the start time, the delivery filter, the cursor and the limit', async () => {
    const list = vi.fn().mockResolvedValue({ data: [{ id: 'evt_1' }], has_more: true });
    sdk.resources['events'] = { list };
    const page = await createStripeEventsApi(TEST_KEY).list({
      types: ['invoice.paid'],
      created: { gte: 1_800_000_000 },
      delivery_success: false,
      starting_after: 'evt_0',
      limit: 50,
    });
    expect(list).toHaveBeenCalledWith({
      types: ['invoice.paid'],
      created: { gte: 1_800_000_000 },
      delivery_success: false,
      starting_after: 'evt_0',
      limit: 50,
    });
    expect(page).toEqual({ data: [{ id: 'evt_1' }], has_more: true });
  });

  it('leaves out the delivery filter and the cursor when they are not given', async () => {
    const list = vi.fn().mockResolvedValue({ data: [], has_more: false });
    sdk.resources['events'] = { list };
    await createStripeEventsApi(TEST_KEY).list({
      types: ['invoice.paid'],
      created: { gte: 1 },
      limit: 10,
    });
    expect(list).toHaveBeenCalledWith({ types: ['invoice.paid'], created: { gte: 1 }, limit: 10 });
  });
});
