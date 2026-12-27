import { describe, expect, it } from 'vitest';
import { createSubscriptionClaims } from '../src/claims/subscription-claims.js';
import type { ClaimsAuth } from '../src/claims/types.js';
import { createMemoryErasedStore } from '../src/erasure/erased-memory-store.js';
import { createMemorySubscriptionStore } from '../src/subscriptions/memory-store.js';
import { syncSubscription } from '../src/subscriptions/sync.js';
import type {
  SubscriptionSnapshot,
  SubscriptionStore,
  SubscriptionWritten,
} from '../src/subscriptions/types.js';

const snapshot = (over: Partial<SubscriptionSnapshot> = {}): SubscriptionSnapshot => ({
  id: 'sub_test_0001',
  customerId: 'cus_test_1',
  uid: 'user_a',
  status: 'active',
  priceIds: ['price_test_1'],
  currentPeriodEnd: 1_800_000_000,
  cancelAtPeriodEnd: false,
  livemode: false,
  ...over,
});

function setup(options: { hideStoredUser?: boolean } = {}) {
  const real = createMemorySubscriptionStore();
  const store: SubscriptionStore = options.hideStoredUser
    ? {
        revision: (id) => real.revision(id),
        upsert: (s, at, expected) => real.upsert(s, at, expected),
        listForUser: (uid, limit) => real.listForUser(uid, limit),
      }
    : real;
  const state = { current: snapshot() };
  const hooked: string[] = [];
  const erased = createMemoryErasedStore();
  const run = (hook?: (s: SubscriptionWritten) => Promise<void>, erasedStore = false) =>
    syncSubscription(
      {
        erased: erasedStore ? erased : false,
        source: { retrieve: () => Promise.resolve(state.current) },
        store,
        now: () => Date.parse('2026-11-20T12:00:00Z'),
        afterWrite:
          hook ??
          ((s) => {
            hooked.push(s.uid);
            return Promise.resolve();
          }),
      },
      'sub_test_0001',
    );
  return { real, store, state, hooked, erased, run };
}

describe('a subscription that moves to another user', () => {
  it('runs the hook for the new user and for the user it left', async () => {
    const { state, hooked, run } = setup();
    await run();
    state.current = snapshot({ uid: 'user_b' });
    hooked.length = 0;
    await run();
    expect(hooked).toEqual(['user_b', 'user_a']);
  });

  it('runs the hook once when the user is unchanged', async () => {
    const { hooked, run } = setup();
    await run();
    hooked.length = 0;
    await run();
    expect(hooked).toEqual(['user_a']);
  });

  it('runs the hook once for a first write and for a store that cannot say who held it before', async () => {
    const first = setup();
    await first.run();
    expect(first.hooked).toEqual(['user_a']);
    const plain = setup({ hideStoredUser: true });
    await plain.run();
    plain.state.current = snapshot({ uid: 'user_b' });
    plain.hooked.length = 0;
    await plain.run();
    expect(plain.hooked).toEqual(['user_b']);
  });

  it('does not run the hook for a user that was erased', async () => {
    const { state, hooked, erased, run } = setup();
    await run();
    state.current = snapshot({ uid: 'user_b' });
    await erased.mark('user_a');
    hooked.length = 0;
    await run(undefined, true);
    expect(hooked).toEqual(['user_b']);
  });

  it('takes the claim from the old user once the subscription is canceled for the new one', async () => {
    const users = new Map<string, Record<string, unknown>>([
      ['user_a', {}],
      ['user_b', {}],
    ]);
    const auth: ClaimsAuth = {
      getUser: (uid) => Promise.resolve({ customClaims: users.get(uid) }),
      setCustomUserClaims: (uid, claims) => {
        users.set(uid, claims ?? {});
        return Promise.resolve();
      },
    };
    const { store, state, run } = setup();
    const claims = createSubscriptionClaims({ auth, subscriptions: store });
    await run(claims);
    expect(users.get('user_a')).toEqual({ subscription: true });
    state.current = snapshot({ uid: 'user_b' });
    await run(claims);
    state.current = snapshot({ uid: 'user_b', status: 'canceled' });
    await run(claims);
    expect(users.get('user_a')).toEqual({});
    expect(users.get('user_b')).toEqual({});
  });

  it('repeats the hook for the old user when its run failed, until it succeeds once', async () => {
    const { state, hooked, run } = setup();
    await run();
    state.current = snapshot({ uid: 'user_b' });
    const failing = (s: SubscriptionWritten) => {
      if (s.uid === 'user_a') return Promise.reject(new Error('auth down'));
      hooked.push(s.uid);
      return Promise.resolve();
    };
    await expect(run(failing)).rejects.toThrow('auth down');
    hooked.length = 0;
    await expect(run(failing)).rejects.toThrow('auth down');
    expect(hooked).toEqual(['user_b']);
    hooked.length = 0;
    await run();
    expect(hooked).toEqual(['user_b', 'user_a']);
    hooked.length = 0;
    await run();
    expect(hooked).toEqual(['user_b']);
  });

  it('repeats both hooks when the run for the new user failed first', async () => {
    const { state, hooked, run } = setup();
    await run();
    hooked.length = 0;
    state.current = snapshot({ uid: 'user_b' });
    const failing = (s: SubscriptionWritten) => {
      if (s.uid === 'user_b') return Promise.reject(new Error('auth down'));
      hooked.push(s.uid);
      return Promise.resolve();
    };
    await expect(run(failing)).rejects.toThrow('auth down');
    expect(hooked).toEqual([]);
    await run();
    expect(hooked).toEqual(['user_b', 'user_a']);
  });

  it('keeps every user it left while their runs fail, and drops the one it comes back to', async () => {
    const { state, hooked, run } = setup();
    await run();
    const failingFor =
      (...uids: string[]) =>
      (s: SubscriptionWritten) => {
        if (uids.includes(s.uid)) return Promise.reject(new Error('auth down'));
        hooked.push(s.uid);
        return Promise.resolve();
      };
    state.current = snapshot({ uid: 'user_b' });
    await expect(run(failingFor('user_a'))).rejects.toThrow('auth down');
    state.current = snapshot({ uid: 'user_c' });
    await expect(run(failingFor('user_a', 'user_b'))).rejects.toThrow('auth down');
    hooked.length = 0;
    await run();
    expect(hooked).toEqual(['user_c', 'user_a', 'user_b']);
    hooked.length = 0;
    state.current = snapshot({ uid: 'user_a' });
    await expect(run(failingFor('user_c'))).rejects.toThrow('auth down');
    hooked.length = 0;
    await run();
    expect(hooked).toEqual(['user_a', 'user_c']);
  });

  it('does not run the hook for an erased user, and does not keep waiting for it', async () => {
    const { state, hooked, erased, run } = setup();
    await run();
    state.current = snapshot({ uid: 'user_b' });
    await erased.mark('user_a');
    const failing = (s: SubscriptionWritten) => {
      if (s.uid === 'user_b') return Promise.reject(new Error('auth down'));
      hooked.push(s.uid);
      return Promise.resolve();
    };
    await expect(run(failing, true)).rejects.toThrow('auth down');
    hooked.length = 0;
    await run(undefined, true);
    expect(hooked).toEqual(['user_b']);
    hooked.length = 0;
    await run(undefined, true);
    expect(hooked).toEqual(['user_b']);
  });

  it('keeps the earlier behaviour for a store that cannot keep the mark: one try for the user it left', async () => {
    const plain = setup({ hideStoredUser: true });
    await plain.run();
    plain.state.current = snapshot({ uid: 'user_b' });
    plain.hooked.length = 0;
    await plain.run();
    await plain.run();
    expect(plain.hooked).toEqual(['user_b', 'user_b']);
  });
});
