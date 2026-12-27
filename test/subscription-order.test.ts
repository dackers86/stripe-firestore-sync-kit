import { describe, expect, it } from 'vitest';
import { createMemorySubscriptionStore } from '../src/subscriptions/memory-store.js';
import type { SubscriptionSnapshot } from '../src/subscriptions/types.js';
import { upsert } from './support/upsert.js';

const snap = (
  over: Partial<SubscriptionSnapshot & { uid: string }> = {},
): SubscriptionSnapshot & { uid: string } => ({
  id: 'sub_test_1',
  customerId: 'cus_test_1',
  uid: 'user_1',
  status: 'active',
  priceIds: ['price_test_1'],
  currentPeriodEnd: 1_800_000_000,
  cancelAtPeriodEnd: false,
  livemode: false,
  ...over,
});

describe('createMemorySubscriptionStore', () => {
  it('stores the state with the period end as a date and the fetch time', async () => {
    const store = createMemorySubscriptionStore();
    expect(await upsert(store, snap(), 1000)).toBe('written');
    expect(store.get('sub_test_1')).toEqual({
      uid: 'user_1',
      customerId: 'cus_test_1',
      status: 'active',
      priceIds: ['price_test_1'],
      currentPeriodEnd: new Date(1_800_000_000_000),
      cancelAtPeriodEnd: false,
      cancelAt: null,
      canceledAt: null,
      trialEnd: null,
      created: null,
      items: [],
      pauseCollection: null,
      requiresAttention: null,
      syncedAtMs: 1000,
    });
  });

  it('keeps newer state when older state arrives later, and keeps a cancellation', async () => {
    const store = createMemorySubscriptionStore();
    const before = await store.revision('sub_test_1');
    await upsert(store, snap({ status: 'past_due' }), 2000);
    expect(await store.upsert(snap({ status: 'active' }), 9000, before)).toBe('conflict');
    expect(store.get('sub_test_1')?.status).toBe('past_due');
    await upsert(store, snap({ status: 'canceled', cancelAtPeriodEnd: true }), 3000);
    expect(await upsert(store, snap({ status: 'active' }), 4000)).toBe('skipped_terminal');
    expect(store.get('sub_test_1')?.status).toBe('canceled');
    expect(store.size()).toBe(1);
  });

  it('stores a null period end as null', async () => {
    const store = createMemorySubscriptionStore();
    await upsert(store, snap({ currentPeriodEnd: null }), 1);
    expect(store.get('sub_test_1')?.currentPeriodEnd).toBeNull();
  });
});
