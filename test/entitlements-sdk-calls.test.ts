import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_LISTED_ENTITLEMENTS,
  createEntitlementsStripeClient,
} from '../src/entitlements/stripe-client.js';
import { resetSdk, sdk } from './support/fake-stripe-sdk.js';

vi.mock('stripe', async () => ({
  default: (await import('./support/fake-stripe-sdk.js')).FakeStripe,
}));

// Key-shaped values are built at run time so that no file contains one.
const TEST_KEY = 'sk_' + 'test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';

beforeEach(resetSdk);

describe('createEntitlementsStripeClient: customers through the SDK', () => {
  it('copies out the id, mode and metadata of a customer', async () => {
    const retrieve = vi.fn().mockResolvedValue({
      id: 'cus_fake1',
      livemode: false,
      metadata: { firebaseUid: 'uid-1' },
      email: 'must-not-travel@example.test',
    });
    sdk.resources['customers'] = { retrieve };
    const result = await createEntitlementsStripeClient(TEST_KEY).customers.retrieve('cus_fake1');
    expect(retrieve).toHaveBeenCalledWith('cus_fake1');
    expect(result).toEqual({
      id: 'cus_fake1',
      livemode: false,
      metadata: { firebaseUid: 'uid-1' },
    });
  });

  it('reports a deleted customer as deleted, in test mode, with no metadata', async () => {
    sdk.resources['customers'] = {
      retrieve: vi.fn().mockResolvedValue({ id: 'cus_gone', deleted: true }),
    };
    expect(await createEntitlementsStripeClient(TEST_KEY).customers.retrieve('cus_gone')).toEqual({
      id: 'cus_gone',
      livemode: false,
      deleted: true,
      metadata: null,
    });
  });
});

describe('createEntitlementsStripeClient: active entitlements through the SDK', () => {
  const listOf = (count: number) => {
    const items = Array.from({ length: count }, (_, i) => ({
      lookup_key: `feature_${String(i)}`,
      id: `ent_${String(i)}`,
    }));
    const autoPagingToArray = vi.fn().mockResolvedValue(items);
    const list = vi.fn().mockReturnValue({ autoPagingToArray });
    sdk.resources['entitlements'] = { activeEntitlements: { list } };
    return { list, autoPagingToArray };
  };

  it('lists a hundred at a time for the customer and returns only the lookup keys', async () => {
    const { list, autoPagingToArray } = listOf(3);
    const result =
      await createEntitlementsStripeClient(TEST_KEY).entitlements.listActive('cus_fake1');
    expect(list).toHaveBeenCalledWith({ customer: 'cus_fake1', limit: 100 });
    expect(autoPagingToArray).toHaveBeenCalledWith({ limit: MAX_LISTED_ENTITLEMENTS + 1 });
    expect(result).toEqual({
      lookupKeys: ['feature_0', 'feature_1', 'feature_2'],
      truncated: false,
    });
  });

  it('is not truncated at exactly the maximum, and truncated one past it with only the maximum kept', async () => {
    listOf(MAX_LISTED_ENTITLEMENTS);
    const exact =
      await createEntitlementsStripeClient(TEST_KEY).entitlements.listActive('cus_fake1');
    expect([exact.lookupKeys.length, exact.truncated]).toEqual([MAX_LISTED_ENTITLEMENTS, false]);
    listOf(MAX_LISTED_ENTITLEMENTS + 1);
    const over =
      await createEntitlementsStripeClient(TEST_KEY).entitlements.listActive('cus_fake1');
    expect([over.lookupKeys.length, over.truncated]).toEqual([MAX_LISTED_ENTITLEMENTS, true]);
    expect(over.lookupKeys.at(-1)).toBe(`feature_${String(MAX_LISTED_ENTITLEMENTS - 1)}`);
  });
});
