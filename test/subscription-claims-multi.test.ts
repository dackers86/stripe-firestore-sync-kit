import { describe, expect, it } from 'vitest';
import {
  createSubscriptionClaims,
  entitlementFor,
  MAX_USER_SUBSCRIPTIONS,
  type ClaimsConfigInput,
} from '../src/claims/subscription-claims.js';
import type { ClaimsAuth } from '../src/claims/types.js';
import {
  createMemorySubscriptionStore,
  type MemorySubscriptionStore,
} from '../src/subscriptions/memory-store.js';
import type {
  SubscriptionSnapshot,
  SubscriptionStore,
  UserSubscription,
} from '../src/subscriptions/types.js';
import { upsert } from './support/upsert.js';

const snapshot = (
  over: Partial<Omit<SubscriptionSnapshot, 'uid'>> & { uid?: string } = {},
): SubscriptionSnapshot & { uid: string } => ({
  id: 'sub_test_a',
  customerId: 'cus_test_1',
  uid: 'user_1',
  status: 'active',
  priceIds: ['price_basic'],
  currentPeriodEnd: 1_800_000_000,
  cancelAtPeriodEnd: false,
  created: 1_700_000_000,
  livemode: false,
  ...over,
});

type Lister = Pick<SubscriptionStore, 'listForUser'>;

function setup(
  config: Partial<Pick<ClaimsConfigInput, 'plans' | 'activeStatuses'>> = {},
  initial: Record<string, unknown> = {},
  through: (memory: MemorySubscriptionStore) => Lister = (memory) => memory,
) {
  const users = new Map<string, Record<string, unknown> | undefined>([['user_1', initial]]);
  const writes: Record<string, unknown>[] = [];
  const logs: string[] = [];
  const auth: ClaimsAuth = {
    getUser: (uid) => Promise.resolve({ customClaims: users.get(uid) }),
    setCustomUserClaims: (uid, claims) => {
      writes.push(claims ?? {});
      users.set(uid, claims ?? undefined);
      return Promise.resolve();
    },
  };
  const memory = createMemorySubscriptionStore();
  const hook = createSubscriptionClaims({
    auth,
    subscriptions: through(memory),
    ...config,
    log: (e) => logs.push(e.code),
  });
  let clock = 1;
  /** Stores the state like the sync does, then runs the hook if it was stored. */
  const write = async (snap: SubscriptionSnapshot & { uid: string }) => {
    clock += 1;
    if ((await upsert(memory, snap, clock)) === 'written') await hook(snap);
  };
  return { users, writes, logs, write, memory, claim: () => users.get('user_1')?.['subscription'] };
}

describe('the claim follows all of the user subscriptions, not the last one written', () => {
  it('keeps the claim when an incomplete first attempt is stored after a paid second subscription', async () => {
    const t = setup();
    await t.write(snapshot({ id: 'sub_test_paid', status: 'active', created: 200 }));
    await t.write(snapshot({ id: 'sub_test_failed', status: 'incomplete', created: 100 }));
    expect(t.claim()).toBe(true);
  });

  it('sets the claim when the failed attempt is stored first and the paid one after it', async () => {
    const t = setup();
    await t.write(snapshot({ id: 'sub_test_failed', status: 'incomplete', created: 100 }));
    expect(t.claim()).toBeUndefined();
    await t.write(snapshot({ id: 'sub_test_paid', status: 'active', created: 200 }));
    expect(t.claim()).toBe(true);
  });

  it('keeps the claim when an incomplete attempt expires after a paid subscription', async () => {
    const t = setup();
    await t.write(snapshot({ id: 'sub_test_failed', status: 'incomplete', created: 100 }));
    await t.write(snapshot({ id: 'sub_test_paid', status: 'active', created: 200 }));
    await t.write(snapshot({ id: 'sub_test_failed', status: 'incomplete_expired', created: 100 }));
    expect(t.claim()).toBe(true);
  });

  it('keeps the claim with one active and one cancelled subscription, in both orders', async () => {
    const a = setup();
    await a.write(snapshot({ id: 'sub_test_old', status: 'canceled', created: 100 }));
    await a.write(snapshot({ id: 'sub_test_new', status: 'active', created: 200 }));
    expect(a.claim()).toBe(true);
    const b = setup();
    await b.write(snapshot({ id: 'sub_test_new', status: 'active', created: 200 }));
    await b.write(snapshot({ id: 'sub_test_old', status: 'canceled', created: 100 }));
    expect(b.claim()).toBe(true);
  });

  it('removes the claim when every subscription is cancelled, and keeps the user other claims', async () => {
    const t = setup({}, { admin: true });
    await t.write(snapshot({ id: 'sub_test_a', status: 'active', created: 100 }));
    await t.write(snapshot({ id: 'sub_test_b', status: 'active', created: 200 }));
    expect(t.users.get('user_1')).toEqual({ admin: true, subscription: true });
    await t.write(snapshot({ id: 'sub_test_a', status: 'canceled', created: 100 }));
    expect(t.claim()).toBe(true);
    await t.write(snapshot({ id: 'sub_test_b', status: 'canceled', created: 200 }));
    expect(t.users.get('user_1')).toEqual({ admin: true });
  });

  it('treats a trial as entitled next to a cancelled subscription', async () => {
    const t = setup();
    await t.write(snapshot({ id: 'sub_test_old', status: 'canceled', created: 100 }));
    await t.write(snapshot({ id: 'sub_test_trial', status: 'trialing', created: 200 }));
    expect(t.claim()).toBe(true);
  });

  it('grants the entitlement for a past due subscription only when the configuration lists that status', async () => {
    const strict = setup();
    await strict.write(snapshot({ status: 'past_due' }));
    expect(strict.claim()).toBeUndefined();
    const lenient = setup({ activeStatuses: ['active', 'trialing', 'past_due'] });
    await lenient.write(snapshot({ status: 'past_due' }));
    expect(lenient.claim()).toBe(true);
  });

  it('does not mix up two users', async () => {
    const t = setup();
    await upsert(t.memory, snapshot({ id: 'sub_test_other', uid: 'user_2', status: 'active' }), 1);
    await t.write(snapshot({ id: 'sub_test_mine', status: 'canceled' }));
    expect(t.claim()).toBeUndefined();
  });
});

describe('the plan name in the claim', () => {
  const plans = { price_basic: 'basic', price_pro: 'pro' };

  it('carries the plan of the most recently created entitled subscription, whatever the write order', async () => {
    const orders = [
      ['sub_test_old', 'sub_test_new'],
      ['sub_test_new', 'sub_test_old'],
    ] as const;
    for (const order of orders) {
      const t = setup({ plans });
      for (const id of order) {
        await t.write(
          id === 'sub_test_old'
            ? snapshot({ id, priceIds: ['price_basic'], created: 100 })
            : snapshot({ id, priceIds: ['price_pro'], created: 200 }),
        );
      }
      expect(t.claim(), order.join()).toBe('pro');
    }
  });

  it('moves to the other plan when the newer subscription is cancelled (upgrade, then cancel)', async () => {
    const t = setup({ plans });
    await t.write(snapshot({ id: 'sub_test_old', priceIds: ['price_basic'], created: 100 }));
    await t.write(snapshot({ id: 'sub_test_new', priceIds: ['price_pro'], created: 200 }));
    await t.write(
      snapshot({ id: 'sub_test_new', status: 'canceled', priceIds: ['price_pro'], created: 200 }),
    );
    expect(t.claim()).toBe('basic');
  });

  it('ignores the plan of a subscription that is not entitled', async () => {
    const t = setup({ plans });
    await t.write(snapshot({ id: 'sub_test_old', priceIds: ['price_basic'], created: 100 }));
    await t.write(
      snapshot({ id: 'sub_test_new', status: 'incomplete', priceIds: ['price_pro'], created: 200 }),
    );
    expect(t.claim()).toBe('basic');
  });
});

describe('entitlementFor', () => {
  const config = { activeStatuses: ['active', 'trialing'], plans: { price_pro: 'pro' } };
  const sub = (over: Partial<UserSubscription>): UserSubscription => ({
    id: 'sub_test_a',
    status: 'active',
    priceIds: [],
    createdMs: 0,
    ...over,
  });

  it('is undefined with no entitled subscription and true when none of the entitled ones has a plan', () => {
    expect(entitlementFor(config, [])).toBeUndefined();
    expect(
      entitlementFor(config, [sub({ status: 'canceled', priceIds: ['price_pro'] })]),
    ).toBeUndefined();
    expect(entitlementFor(config, [sub({ priceIds: ['price_unknown'] })])).toBe(true);
  });

  it('takes the plan of the newest entitled subscription that has one, and does not depend on the order of the list', () => {
    const list = [
      sub({ id: 'sub_test_a', createdMs: 100, priceIds: ['price_pro'] }),
      sub({ id: 'sub_test_b', createdMs: 200, priceIds: ['price_unknown'] }),
    ];
    expect(entitlementFor(config, list)).toBe('pro');
    expect(entitlementFor(config, [...list].reverse())).toBe('pro');
  });

  it('breaks a tie on the creation time by the higher subscription id', () => {
    const plans = { price_a: 'plan_a', price_b: 'plan_b' };
    const list = [
      sub({ id: 'sub_test_1', createdMs: 5, priceIds: ['price_a'] }),
      sub({ id: 'sub_test_2', createdMs: 5, priceIds: ['price_b'] }),
    ];
    expect(entitlementFor({ ...config, plans }, list)).toBe('plan_b');
    expect(entitlementFor({ ...config, plans }, [...list].reverse())).toBe('plan_b');
  });
});

describe('bounds, size and concurrency', () => {
  it('asks the store for at most 100 subscriptions', async () => {
    const asked: number[] = [];
    const t = setup({}, {}, (memory) => ({
      listForUser: (uid, limit) => {
        asked.push(limit);
        return memory.listForUser(uid, limit);
      },
    }));
    await t.write(snapshot());
    expect(MAX_USER_SUBSCRIPTIONS).toBe(100);
    expect(new Set(asked)).toEqual(new Set([100]));
  });

  it('leaves the claim alone and logs subscriptions_truncated when even the larger read is cut off', async () => {
    // A user with more than 100 subscriptions is read in full, up to 10,000; only a read that is still cut off after that leaves the claim unchanged.
    const asked: number[] = [];
    const t = setup({}, { subscription: true }, () => ({
      listForUser: (_uid, limit) => {
        asked.push(limit);
        return Promise.resolve({ subscriptions: [], truncated: true });
      },
    }));
    await t.write(snapshot({ status: 'canceled' }));
    expect(asked.slice(0, 2)).toEqual([100, 10_000]);
    expect(t.writes).toEqual([]);
    expect(t.claim()).toBe(true);
    expect(t.logs).toContain('subscriptions_truncated');
  });

  it('removes the claim when the paid subscription is cancelled and the user has more than 100 stored subscriptions', async () => {
    const t = setup({}, { subscription: true });
    for (let n = 0; n < 150; n += 1) {
      await upsert(
        t.memory,
        snapshot({
          id: `sub_test_old_${String(n).padStart(3, '0')}`,
          status: 'canceled',
          created: n,
        }),
        1,
      );
    }
    await t.write(snapshot({ id: 'sub_test_paid', status: 'canceled', created: 1_000 }));
    expect(t.claim()).toBeUndefined();
    expect(t.logs).not.toContain('subscriptions_truncated');
  });

  it('keeps the claim when one of more than 100 stored subscriptions is still active', async () => {
    const t = setup({}, {});
    for (let n = 0; n < 150; n += 1) {
      await upsert(
        t.memory,
        snapshot({
          id: `sub_test_old_${String(n).padStart(3, '0')}`,
          status: 'canceled',
          created: n,
        }),
        1,
      );
    }
    await t.write(snapshot({ id: 'sub_test_paid', status: 'active', created: 1_000 }));
    expect(t.claim()).toBe(true);
  });

  it('reads a user with 100 or fewer stored subscriptions once', async () => {
    const asked: number[] = [];
    const t = setup({}, {}, (memory) => ({
      listForUser: (uid, limit) => {
        asked.push(limit);
        return memory.listForUser(uid, limit);
      },
    }));
    await t.write(snapshot());
    expect(new Set(asked)).toEqual(new Set([100]));
  });

  it('still refuses a result over 1000 bytes and writes nothing', async () => {
    const t = setup({}, { other: 'x'.repeat(1_000) });
    await t.write(snapshot());
    expect(t.writes).toEqual([]);
    expect(t.logs).toContain('claims_too_large');
  });

  it('ends on the right claim when writes run at the same time', async () => {
    for (let round = 0; round < 20; round += 1) {
      const t = setup();
      await Promise.all([
        t.write(snapshot({ id: 'sub_test_failed', status: 'incomplete', created: 100 })),
        t.write(snapshot({ id: 'sub_test_paid', status: 'active', created: 200 })),
        t.write(snapshot({ id: 'sub_test_old', status: 'canceled', created: 50 })),
      ]);
      expect(t.claim(), `round ${String(round)}`).toBe(true);
    }
  });

  it('catches a subscription that another write stored between the read and the claim write', async () => {
    let first = true;
    const t = setup({}, {}, (memory) => ({
      async listForUser(uid, limit) {
        const answer = await memory.listForUser(uid, limit);
        if (first) {
          first = false;
          await upsert(
            memory,
            snapshot({ id: 'sub_test_late', status: 'active', created: 300 }),
            9,
          );
        }
        return answer;
      },
    }));
    await t.write(snapshot({ id: 'sub_test_old', status: 'canceled', created: 100 }));
    expect(t.claim()).toBe(true);
  });

  it('refuses a config without a subscription store that can list', () => {
    const auth: ClaimsAuth = {
      getUser: () => Promise.resolve({}),
      setCustomUserClaims: () => Promise.resolve(),
    };
    expect(() => createSubscriptionClaims({ auth, subscriptions: {} as never })).toThrow(TypeError);
  });
});
