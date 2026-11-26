import { describe, expect, it } from 'vitest';
import { decideWrite } from '../src/subscriptions/order.js';
import { createMemorySubscriptionStore } from '../src/subscriptions/memory-store.js';
import type { SubscriptionSnapshot } from '../src/subscriptions/types.js';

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

describe('decideWrite', () => {
  it('writes when nothing is stored, when the fetch is newer and when it is the same fetch again', () => {
    expect(decideWrite(undefined, { status: 'active' }, 100)).toBe('written');
    expect(decideWrite({ status: 'active', syncedAtMs: 100 }, { status: 'past_due' }, 101)).toBe(
      'written',
    );
    expect(decideWrite({ status: 'active', syncedAtMs: 100 }, { status: 'active' }, 100)).toBe(
      'written',
    );
  });

  it('skips a fetch that started earlier than the stored one', () => {
    expect(decideWrite({ status: 'active', syncedAtMs: 200 }, { status: 'past_due' }, 100)).toBe(
      'skipped_older',
    );
  });

  it('never moves a canceled subscription back to another status, even with a newer fetch', () => {
    expect(decideWrite({ status: 'canceled', syncedAtMs: 100 }, { status: 'active' }, 500)).toBe(
      'skipped_terminal',
    );
    expect(decideWrite({ status: 'canceled', syncedAtMs: 100 }, { status: 'canceled' }, 500)).toBe(
      'written',
    );
  });
});

describe('createMemorySubscriptionStore', () => {
  it('stores the state with the period end as a date and the fetch time', async () => {
    const store = createMemorySubscriptionStore();
    expect(await store.upsert(snap(), 1000)).toBe('written');
    expect(store.get('sub_test_1')).toEqual({
      uid: 'user_1',
      customerId: 'cus_test_1',
      status: 'active',
      priceIds: ['price_test_1'],
      currentPeriodEnd: new Date(1_800_000_000_000),
      cancelAtPeriodEnd: false,
      trialEnd: null,
      created: null,
      items: [],
      pauseCollection: null,
      syncedAtMs: 1000,
    });
  });

  it('keeps newer state when older state arrives later, and keeps a cancellation', async () => {
    const store = createMemorySubscriptionStore();
    await store.upsert(snap({ status: 'past_due' }), 2000);
    expect(await store.upsert(snap({ status: 'active' }), 1000)).toBe('skipped_older');
    expect(store.get('sub_test_1')?.status).toBe('past_due');
    await store.upsert(snap({ status: 'canceled', cancelAtPeriodEnd: true }), 3000);
    expect(await store.upsert(snap({ status: 'active' }), 4000)).toBe('skipped_terminal');
    expect(store.get('sub_test_1')?.status).toBe('canceled');
    expect(store.size()).toBe(1);
  });

  it('stores a null period end as null', async () => {
    const store = createMemorySubscriptionStore();
    await store.upsert(snap({ currentPeriodEnd: null }), 1);
    expect(store.get('sub_test_1')?.currentPeriodEnd).toBeNull();
  });
});
