import { describe, expect, it } from 'vitest';
import {
  createSubscriptionClaims,
  defineClaimsConfig,
  entitlementFor,
} from '../src/claims/subscription-claims.js';
import type { ClaimsAuth } from '../src/claims/types.js';
import { createFirestoreSubscriptionStore } from '../src/subscriptions/firestore-store.js';
import { createMemorySubscriptionStore } from '../src/subscriptions/memory-store.js';
import type {
  SubscriptionSnapshot,
  SubscriptionStore,
  UserSubscription,
} from '../src/subscriptions/types.js';
import { createFakeFirestore } from './support/fake-firestore.js';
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
  created: 1_700_000_000,
  livemode: false,
  ...over,
});

const paused = { behavior: 'void', resumesAt: null };

const kinds: [string, () => SubscriptionStore][] = [
  ['memory', () => createMemorySubscriptionStore()],
  ['Firestore (fake)', () => createFirestoreSubscriptionStore(createFakeFirestore())],
];

describe.each(kinds)('listForUser on the %s store and a paused collection', (_name, make) => {
  it('says that a subscription with paused collection is paused, for every behaviour and with or without a resume time', async () => {
    const store = make();
    await upsert(store, snap({ id: 'sub_test_1', pauseCollection: paused }), 1);
    await upsert(
      store,
      snap({
        id: 'sub_test_2',
        pauseCollection: { behavior: 'keep_as_draft', resumesAt: 1_800_000_000 },
      }),
      1,
    );
    await upsert(
      store,
      snap({
        id: 'sub_test_3',
        pauseCollection: { behavior: 'mark_uncollectible', resumesAt: null },
      }),
      1,
    );
    const { subscriptions } = await store.listForUser('user_1', 10);
    expect(subscriptions.map((s) => s.paused)).toEqual([true, true, true]);
  });

  it('gives no pause for a subscription whose collection is not paused', async () => {
    const store = make();
    await upsert(store, snap({ id: 'sub_test_1', pauseCollection: null }), 1);
    await upsert(store, snap({ id: 'sub_test_2' }), 1);
    const { subscriptions } = await store.listForUser('user_1', 10);
    expect(subscriptions.map((s) => s.paused === true)).toEqual([false, false]);
  });
});

describe('entitlementFor and a paused collection', () => {
  const base = { activeStatuses: ['active', 'trialing'], plans: { price_pro: 'pro' } };
  const sub = (over: Partial<UserSubscription> = {}): UserSubscription => ({
    id: 'sub_test_a',
    status: 'active',
    priceIds: ['price_pro'],
    createdMs: 0,
    ...over,
  });

  it('does not count a paused subscription when the option is not_entitled', () => {
    const config = { ...base, pausedCollection: 'not_entitled' as const };
    expect(entitlementFor(config, [sub({ paused: true })])).toBeUndefined();
  });

  it('counts a paused subscription as before by default and with the option entitled', () => {
    expect(entitlementFor(base, [sub({ paused: true })])).toBe('pro');
    expect(entitlementFor({ ...base, pausedCollection: 'entitled' }, [sub({ paused: true })])).toBe(
      'pro',
    );
  });

  it('counts a subscription with no pause field as not paused', () => {
    const config = { ...base, pausedCollection: 'not_entitled' as const };
    expect(entitlementFor(config, [sub()])).toBe('pro');
    expect(entitlementFor(config, [sub({ paused: false })])).toBe('pro');
  });

  it('keeps the claim from another subscription of the user that is not paused, without the plan of the paused one', () => {
    const config = { ...base, pausedCollection: 'not_entitled' as const };
    const list = [
      sub({ id: 'sub_test_a', paused: true, createdMs: 200 }),
      sub({ id: 'sub_test_b', priceIds: ['price_other'], createdMs: 100 }),
    ];
    expect(entitlementFor(config, list)).toBe(true);
  });
});

describe('the claims hook and a paused collection', () => {
  function run(
    pausedCollection: 'entitled' | 'not_entitled' | undefined,
    pause: { behavior: string; resumesAt: number | null } | null,
  ) {
    const claims = new Map<string, Record<string, unknown> | undefined>([['user_1', {}]]);
    const auth: ClaimsAuth = {
      getUser: (uid) => Promise.resolve({ customClaims: claims.get(uid) }),
      setCustomUserClaims: (uid, next) => {
        claims.set(uid, next ?? undefined);
        return Promise.resolve();
      },
    };
    const store = createMemorySubscriptionStore();
    const hook = createSubscriptionClaims({
      auth,
      subscriptions: store,
      ...(pausedCollection === undefined ? {} : { pausedCollection }),
    });
    const stored = snap({ pauseCollection: pause });
    return upsert(store, stored, 1).then(async () => {
      await hook(stored);
      return claims.get('user_1');
    });
  }

  it('removes the claim of a paused subscription when the option is not_entitled', async () => {
    expect(await run('not_entitled', paused)).toEqual({});
  });

  it('keeps the claim of a paused subscription by default and with the option entitled', async () => {
    expect(await run(undefined, paused)).toEqual({ subscription: true });
    expect(await run('entitled', paused)).toEqual({ subscription: true });
  });

  it('sets the claim for a subscription that is not paused, with the option not_entitled', async () => {
    expect(await run('not_entitled', null)).toEqual({ subscription: true });
  });

  it('works with a store whose list has no pause field', async () => {
    const claims = new Map<string, Record<string, unknown> | undefined>([['user_1', {}]]);
    const auth: ClaimsAuth = {
      getUser: (uid) => Promise.resolve({ customClaims: claims.get(uid) }),
      setCustomUserClaims: (uid, next) => {
        claims.set(uid, next ?? undefined);
        return Promise.resolve();
      },
    };
    const hook = createSubscriptionClaims({
      auth,
      pausedCollection: 'not_entitled',
      subscriptions: {
        listForUser: () =>
          Promise.resolve({
            subscriptions: [{ id: 'sub_test_1', status: 'active', priceIds: [], createdMs: 0 }],
            truncated: false,
          }),
      },
    });
    await hook(snap());
    expect(claims.get('user_1')).toEqual({ subscription: true });
  });

  it('refuses a value for pausedCollection that is not one of the two', () => {
    const auth: ClaimsAuth = {
      getUser: () => Promise.resolve({ customClaims: {} }),
      setCustomUserClaims: () => Promise.resolve(),
    };
    const subscriptions = createMemorySubscriptionStore();
    for (const bad of ['', 'paused', 'NOT_ENTITLED', 1]) {
      expect(() =>
        defineClaimsConfig({ auth, subscriptions, pausedCollection: bad as 'entitled' }),
      ).toThrow(/pausedCollection/);
    }
  });
});
