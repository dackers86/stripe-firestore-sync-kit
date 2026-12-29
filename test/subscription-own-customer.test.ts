import { describe, expect, it } from 'vitest';
import { createMemorySubscriptionStore } from '../src/subscriptions/memory-store.js';
import { syncSubscription, type SubscriptionSyncLog } from '../src/subscriptions/sync.js';
import {
  createSubscriptionSource,
  type RetrievedSubscription,
} from '../src/subscriptions/stripe-source.js';

const retrieved = (customerMetadata: Record<string, string> | null): RetrievedSubscription => ({
  id: 'sub_test_0001',
  status: 'active',
  livemode: false,
  cancel_at_period_end: false,
  metadata: { firebaseUid: 'user_1' },
  customer: { id: 'cus_test_1', metadata: { firebaseUid: 'user_1', ...customerMetadata } },
  items: { data: [{ current_period_end: 1_800_000_000, price: { id: 'price_test_1' } }] },
});

function world(customerMetadata: Record<string, string> | null, setting?: Record<string, string>) {
  const store = createMemorySubscriptionStore();
  const logs: SubscriptionSyncLog[] = [];
  const hooked: string[] = [];
  const source = createSubscriptionSource({
    subscriptions: { retrieve: () => Promise.resolve(retrieved(customerMetadata)) },
  });
  const options = {
    erased: false as const,
    source,
    store,
    log: (entry: SubscriptionSyncLog) => logs.push(entry),
    afterWrite: (s: { uid: string }) => {
      hooked.push(s.uid);
      return Promise.resolve();
    },
    ...(setting === undefined ? {} : { customerMetadata: setting }),
  };
  return { store, logs, hooked, run: () => syncSubscription(options, 'sub_test_0001') };
}

describe('a subscription on an account that two apps share', () => {
  it('stores the other app subscription when no setting is given (unchanged)', async () => {
    const w = world({ app: 'b' });
    expect(await w.run()).toBe('written');
    expect(w.hooked).toEqual(['user_1']);
  });

  it('skips a subscription whose customer lacks the entries, stores nothing and runs no hook', async () => {
    const w = world({ app: 'b' }, { app: 'a' });
    expect(await w.run()).toBe('not_own_customer');
    expect(w.hooked).toEqual([]);
    expect(w.logs).toContainEqual({ code: 'not_own_customer', subscriptionId: 'sub_test_0001' });
    expect(await w.store.storedUser?.('sub_test_0001')).toBeUndefined();
  });

  it('skips a customer with no metadata of the setting', async () => {
    const w = world(null, { app: 'a' });
    expect(await w.run()).toBe('not_own_customer');
    expect(w.hooked).toEqual([]);
  });

  it('stores a subscription whose customer carries every entry', async () => {
    const w = world({ app: 'a', tier: 'x' }, { app: 'a' });
    expect(await w.run()).toBe('written');
    expect(w.hooked).toEqual(['user_1']);
  });

  it('refuses a setting that is not valid, before any fetch', async () => {
    const w = world({ app: 'a' }, { firebaseUid: 'x' });
    await expect(w.run()).rejects.toThrow(TypeError);
  });

  it('skips a deleted customer that this deployment never stored, and keeps one it already stores', async () => {
    const store = createMemorySubscriptionStore();
    const hooked: string[] = [];
    const deleted = {
      ...retrieved(null),
      customer: { id: 'cus_test_1', deleted: true },
    } as RetrievedSubscription;
    const source = createSubscriptionSource({
      subscriptions: { retrieve: () => Promise.resolve(deleted) },
    });
    const own = createSubscriptionSource({
      subscriptions: { retrieve: () => Promise.resolve(retrieved({ app: 'a' })) },
    });
    const options = {
      erased: false as const,
      store,
      customerMetadata: { app: 'a' },
      afterWrite: (s: { uid: string }) => {
        hooked.push(s.uid);
        return Promise.resolve();
      },
    };
    expect(await syncSubscription({ ...options, source }, 'sub_test_0001')).toBe(
      'not_own_customer',
    );
    expect(hooked).toEqual([]);
    expect(await syncSubscription({ ...options, source: own }, 'sub_test_0001')).toBe('written');
    hooked.length = 0;
    expect(await syncSubscription({ ...options, source }, 'sub_test_0001')).not.toBe(
      'not_own_customer',
    );
  });
});
