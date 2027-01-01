import { describe, expect, it } from 'vitest';
import {
  createUserClaimsRefresh,
  type UserClaimsRefreshInput,
} from '../src/claims/subscription-claims.js';
import type { ClaimsAuth } from '../src/claims/types.js';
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
  created: 1_700_000_000,
  livemode: false,
  ...over,
});

function setup(
  claims: Record<string, Record<string, unknown> | undefined> = { user_1: {} },
  extra: Partial<UserClaimsRefreshInput> = {},
) {
  const users = new Map(Object.entries(claims));
  const writes: [string, Record<string, unknown> | null][] = [];
  const logs: string[] = [];
  const auth: ClaimsAuth = {
    getUser(uid) {
      if (!users.has(uid))
        return Promise.reject(Object.assign(new Error('no user'), { code: 'auth/user-not-found' }));
      return Promise.resolve({ customClaims: users.get(uid) });
    },
    setCustomUserClaims(uid, next) {
      writes.push([uid, next]);
      users.set(uid, next ?? undefined);
      return Promise.resolve();
    },
  };
  const store = createMemorySubscriptionStore();
  const refresh = createUserClaimsRefresh({
    auth,
    subscriptions: store,
    log: (entry) => logs.push(entry.code),
    ...extra,
  });
  return { users, writes, logs, store, refresh };
}

describe('the claim for one user id, set without a subscription write', () => {
  it('sets the claim for a user with an entitled subscription and no claim', async () => {
    const t = setup();
    await upsert(t.store, snap(), 1);
    expect(await t.refresh('user_1')).toEqual({ outcome: 'written', removedOldClaim: false });
    expect(t.users.get('user_1')).toEqual({ subscription: true });
  });

  it('uses the plans and the activeStatuses of its own config, and pausedCollection', async () => {
    const t = setup(
      { user_1: {}, user_2: {} },
      {
        plans: { price_test_1: 'pro' },
        activeStatuses: ['active'],
        pausedCollection: 'not_entitled',
      },
    );
    await upsert(t.store, snap(), 1);
    await upsert(
      t.store,
      snap({
        id: 'sub_test_2',
        uid: 'user_2',
        pauseCollection: { behavior: 'void', resumesAt: null },
      }),
      1,
    );
    await t.refresh('user_1');
    await t.refresh('user_2');
    expect(t.users.get('user_1')).toEqual({ subscription: 'pro' });
    expect(t.users.get('user_2')).toEqual({});
  });

  it('removes the claim of a user with no entitled subscription and keeps the other claims', async () => {
    const t = setup({ user_1: { admin: true, subscription: true } });
    await upsert(t.store, snap({ status: 'canceled' }), 1);
    expect(await t.refresh('user_1')).toEqual({ outcome: 'written', removedOldClaim: false });
    expect(t.users.get('user_1')).toEqual({ admin: true });
  });

  it('writes nothing when the claims already match', async () => {
    const t = setup({ user_1: { admin: true, subscription: true } });
    await upsert(t.store, snap(), 1);
    expect(await t.refresh('user_1')).toEqual({ outcome: 'unchanged', removedOldClaim: false });
    expect(t.writes).toEqual([]);
  });

  it('answers user_not_found for a user that Auth does not have, and writes nothing', async () => {
    const t = setup({});
    await upsert(t.store, snap(), 1);
    expect(await t.refresh('user_1')).toEqual({
      outcome: 'user_not_found',
      removedOldClaim: false,
    });
    expect(t.writes).toEqual([]);
    expect(t.logs).toContain('user_not_found');
  });

  it('writes no subscription: the stored records are as they were', async () => {
    const t = setup();
    await upsert(t.store, snap(), 1);
    const before = JSON.stringify(t.store.get('sub_test_1'));
    await t.refresh('user_1');
    expect(JSON.stringify(t.store.get('sub_test_1'))).toBe(before);
    expect(t.store.size()).toBe(1);
  });
});

describe('removing an old claim name', () => {
  it('removes the named old claim, sets the new one and keeps every other claim', async () => {
    const t = setup({ user_1: { admin: true, premium: true } }, { oldClaimName: 'premium' });
    await upsert(t.store, snap(), 1);
    expect(await t.refresh('user_1')).toEqual({ outcome: 'written', removedOldClaim: true });
    expect(t.users.get('user_1')).toEqual({ admin: true, subscription: true });
    expect(t.writes).toHaveLength(1);
  });

  it('removes the old claim from a user who is not entitled', async () => {
    const t = setup({ user_1: { admin: true, premium: 'pro' } }, { oldClaimName: 'premium' });
    expect(await t.refresh('user_1')).toEqual({ outcome: 'written', removedOldClaim: true });
    expect(t.users.get('user_1')).toEqual({ admin: true });
  });

  it('writes nothing when the old claim is not there and the claim matches', async () => {
    const t = setup({ user_1: { subscription: true } }, { oldClaimName: 'premium' });
    await upsert(t.store, snap(), 1);
    expect(await t.refresh('user_1')).toEqual({ outcome: 'unchanged', removedOldClaim: false });
    expect(t.writes).toEqual([]);
  });

  it('clears all claims with null when the old claim was the only one', async () => {
    const t = setup({ user_1: { premium: true } }, { oldClaimName: 'premium' });
    await t.refresh('user_1');
    expect(t.writes).toEqual([['user_1', null]]);
  });

  it('does not read an inherited property as an old claim: a user with no claims stays unchanged', async () => {
    const t = setup({ user_1: {} }, { oldClaimName: 'constructor' });
    expect(await t.refresh('user_1')).toEqual({ outcome: 'unchanged', removedOldClaim: false });
    expect(t.writes).toEqual([]);
  });

  it('does not read an inherited property as the claim itself: a user with no claims stays unchanged', async () => {
    const t = setup({ user_1: {} }, { claimName: 'constructor' });
    expect(await t.refresh('user_1')).toEqual({ outcome: 'unchanged', removedOldClaim: false });
    expect(t.writes).toEqual([]);
  });

  it('refuses an old claim name that equals the claim name, is reserved or is not a claim name', () => {
    const auth: ClaimsAuth = {
      getUser: () => Promise.resolve({ customClaims: {} }),
      setCustomUserClaims: () => Promise.resolve(),
    };
    const subscriptions = createMemorySubscriptionStore();
    for (const [oldClaimName, claimName] of [
      ['subscription', undefined],
      ['paid', 'paid'],
      ['sub', undefined],
      ['iss', undefined],
      ['Premium', undefined],
      ['', undefined],
      ['a'.repeat(33), undefined],
    ] as const) {
      expect(
        () =>
          createUserClaimsRefresh({
            auth,
            subscriptions,
            oldClaimName,
            ...(claimName === undefined ? {} : { claimName }),
          }),
        `${oldClaimName} with ${claimName ?? 'default'}`,
      ).toThrow(/oldClaimName|claimName/);
    }
  });
});

describe('what the run reports, and what it leaves alone', () => {
  it('changes nothing for a user with more stored subscriptions than the largest read and reports it', async () => {
    const t = setup({ user_1: { subscription: true } });
    const refresh = createUserClaimsRefresh({
      auth: {
        getUser: () => Promise.resolve({ customClaims: { subscription: true } }),
        setCustomUserClaims: (uid, next) => {
          t.writes.push([uid, next]);
          return Promise.resolve();
        },
      },
      subscriptions: {
        listForUser: () => Promise.resolve({ subscriptions: [], truncated: true }),
      },
      log: (entry) => t.logs.push(entry.code),
    });
    expect(await refresh('user_1')).toEqual({
      outcome: 'subscriptions_truncated',
      removedOldClaim: false,
    });
    expect(t.writes).toEqual([]);
    expect(t.logs).toContain('subscriptions_truncated');
  });

  it('does not write when the claims would be over 1000 bytes, and reports it', async () => {
    const t = setup({ user_1: { big: 'x'.repeat(990) } });
    await upsert(t.store, snap(), 1);
    expect(await t.refresh('user_1')).toEqual({
      outcome: 'claims_too_large',
      removedOldClaim: false,
      overByBytes: JSON.stringify({ big: 'x'.repeat(990), subscription: true }).length - 1000,
    });
    expect(t.writes).toEqual([]);
    expect(t.logs).toContain('claims_too_large');
  });

  it('says how many bytes a change to a longer plan name is over, and keeps the old claim', async () => {
    const room = 1000 - JSON.stringify({ big: '', subscription: 'pro' }).length;
    const big = { big: 'x'.repeat(room) };
    const t = setup(
      { user_1: { ...big, subscription: 'pro' } },
      { plans: { price_test_1: 'team' } },
    );
    await upsert(t.store, snap(), 1);
    expect(await t.refresh('user_1')).toEqual({
      outcome: 'claims_too_large',
      removedOldClaim: false,
      overByBytes: 1,
    });
    expect(t.writes).toEqual([]);
    expect(t.users.get('user_1')).toEqual({ ...big, subscription: 'pro' });
  });

  it('writes a change to a shorter plan name at the same limit', async () => {
    const room = 1000 - JSON.stringify({ big: '', subscription: 'team' }).length;
    const big = { big: 'x'.repeat(room) };
    const t = setup(
      { user_1: { ...big, subscription: 'team' } },
      { plans: { price_test_1: 'pro' } },
    );
    await upsert(t.store, snap(), 1);
    expect(await t.refresh('user_1')).toEqual({ outcome: 'written', removedOldClaim: false });
    expect(t.users.get('user_1')).toEqual({ ...big, subscription: 'pro' });
  });

  it('removes the claim when nothing is entitled, even when the other claims are over 1000 bytes', async () => {
    const big = { big: 'x'.repeat(1100) };
    const t = setup({ user_1: { ...big, subscription: true } });
    expect(await t.refresh('user_1')).toEqual({ outcome: 'written', removedOldClaim: false });
    expect(t.writes).toEqual([['user_1', big]]);
    expect(t.logs).not.toContain('claims_too_large');
  });

  it('removes an old claim name in a write that adds nothing, even over 1000 bytes', async () => {
    const big = { big: 'x'.repeat(1100) };
    const t = setup({ user_1: { ...big, premium: true } }, { oldClaimName: 'premium' });
    expect(await t.refresh('user_1')).toEqual({ outcome: 'written', removedOldClaim: true });
    expect(t.writes).toEqual([['user_1', big]]);
  });

  it('still refuses to add a claim when the result would be over 1000 bytes', async () => {
    const t = setup(
      { user_1: { big: 'x'.repeat(1100), premium: true } },
      { oldClaimName: 'premium' },
    );
    await upsert(t.store, snap(), 1);
    expect((await t.refresh('user_1')).outcome).toBe('claims_too_large');
    expect(t.writes).toEqual([]);
  });

  it('throws when the read of the subscriptions fails, and writes nothing', async () => {
    const t = setup();
    const refresh = createUserClaimsRefresh({
      auth: {
        getUser: () => Promise.resolve({ customClaims: {} }),
        setCustomUserClaims: (uid, next) => {
          t.writes.push([uid, next]);
          return Promise.resolve();
        },
      },
      subscriptions: { listForUser: () => Promise.reject(new Error('read failed')) },
    });
    await expect(refresh('user_1')).rejects.toThrow('read failed');
    expect(t.writes).toEqual([]);
  });

  it('refuses a user id that is not a non-empty string', async () => {
    const t = setup();
    for (const bad of ['', 1, null, undefined]) {
      await expect(t.refresh(bad as string)).rejects.toThrow(TypeError);
    }
  });
});
