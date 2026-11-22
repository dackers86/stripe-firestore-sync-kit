import { describe, expect, it } from 'vitest';
import {
  createSubscriptionClaims,
  type ClaimsConfigInput,
} from '../src/claims/subscription-claims.js';
import type { ClaimsAuth } from '../src/claims/types.js';
import {
  createMemorySubscriptionStore,
  type MemorySubscriptionStore,
} from '../src/subscriptions/memory-store.js';
import type { SubscriptionSnapshot, SubscriptionStore } from '../src/subscriptions/types.js';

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
    if ((await memory.upsert(snap, clock)) === 'written') await hook(snap);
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
    await t.memory.upsert(snapshot({ id: 'sub_test_other', uid: 'user_2', status: 'active' }), 1);
    await t.write(snapshot({ id: 'sub_test_mine', status: 'canceled' }));
    expect(t.claim()).toBeUndefined();
  });
});
