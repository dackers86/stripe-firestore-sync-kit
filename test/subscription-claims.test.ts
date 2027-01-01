import { describe, expect, it } from 'vitest';
import {
  createSubscriptionClaims,
  defineClaimsConfig,
  type ClaimsConfigInput,
} from '../src/claims/subscription-claims.js';
import type { ClaimsAuth } from '../src/claims/types.js';
import { createMemorySubscriptionStore } from '../src/subscriptions/memory-store.js';
import { createSubscriptionHandlers } from '../src/subscriptions/sync.js';
import type { SubscriptionSnapshot, SubscriptionSource } from '../src/subscriptions/types.js';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { createWebhookHandler } from '../src/webhook/handler.js';
import { FAKE_SECRET, eventBody, header } from './support/sign.js';

const NOW_MS = Date.parse('2026-11-20T12:00:00Z');

const snapshot = (over: Partial<SubscriptionSnapshot> = {}): SubscriptionSnapshot => ({
  id: 'sub_test_0001',
  customerId: 'cus_test_1',
  uid: 'user_1',
  status: 'active',
  priceIds: ['price_test_1'],
  currentPeriodEnd: 1_800_000_000,
  cancelAtPeriodEnd: false,
  livemode: false,
  ...over,
});

/** A subscription list that holds the given snapshots of one user, as a store's `listForUser` would answer. */
const listing = (...snapshots: SubscriptionSnapshot[]) => ({
  listForUser: () =>
    Promise.resolve({
      subscriptions: snapshots.map((s) => ({
        id: s.id,
        status: s.status,
        priceIds: s.priceIds,
        createdMs: 0,
      })),
      truncated: false,
    }),
});

/** A fake Firebase Auth: one claims object per user, every write recorded. It never touches the network. */
function fakeAuth(initial: Record<string, Record<string, unknown>> = {}) {
  const users = new Map<string, Record<string, unknown> | undefined>(Object.entries(initial));
  const writes: [string, Record<string, unknown> | null][] = [];
  const reads: string[] = [];
  const auth: ClaimsAuth = {
    getUser(uid) {
      reads.push(uid);
      if (!users.has(uid))
        return Promise.reject(Object.assign(new Error('no user'), { code: 'auth/user-not-found' }));
      return Promise.resolve({ customClaims: users.get(uid) });
    },
    setCustomUserClaims(uid, claims) {
      writes.push([uid, claims]);
      users.set(uid, claims ?? undefined);
      return Promise.resolve();
    },
  };
  return { auth, users, writes, reads };
}

function setup(
  options: {
    config?: Omit<ClaimsConfigInput, 'auth' | 'log' | 'subscriptions'>;
    initial?: Record<string, Record<string, unknown>>;
    answer?: () => Promise<SubscriptionSnapshot | null>;
  } = {},
) {
  const fake = fakeAuth(options.initial ?? { user_1: {} });
  const state = {
    answer: options.answer ?? (() => Promise.resolve<SubscriptionSnapshot | null>(snapshot())),
  };
  const source: SubscriptionSource = { retrieve: () => state.answer() };
  const clock = { ms: NOW_MS };
  const logs: { code: string }[] = [];
  const subscriptionStore = createMemorySubscriptionStore();
  const claims = createSubscriptionClaims({
    auth: fake.auth,
    subscriptions: subscriptionStore,
    ...(options.config ?? {}),
    log: (e) => logs.push(e),
  });
  const events = createMemoryEventStore();
  const handle = createWebhookHandler({
    endpointSecret: FAKE_SECRET,
    store: events,
    now: () => clock.ms,
    handlers: createSubscriptionHandlers({
      erased: false,
      source,
      store: subscriptionStore,
      now: () => clock.ms,
      afterWrite: claims,
    }),
  });
  const deliver = (id: string, type = 'customer.subscription.updated') => {
    const body = eventBody({
      id,
      type,
      data: { object: { id: 'sub_test_0001', object: 'subscription' } },
    });
    return handle({
      method: 'POST',
      headers: { 'stripe-signature': header(FAKE_SECRET, Math.floor(clock.ms / 1000), body) },
      rawBody: body,
    });
  };
  return { ...fake, state, clock, logs, events, deliver };
}

describe('the subscription claims hook', () => {
  it('sets the claim for a paid subscription and keeps the claims it did not set', async () => {
    const t = setup({ initial: { user_1: { admin: true } } });
    expect((await t.deliver('evt_test_1')).status).toBe(200);
    expect(t.users.get('user_1')).toEqual({ admin: true, subscription: true });
  });

  it('treats a trial as active and every other status as not active', async () => {
    for (const [status, active] of [
      ['active', true],
      ['trialing', true],
      ['past_due', false],
      ['unpaid', false],
      ['canceled', false],
      ['incomplete', false],
      ['paused', false],
    ] as const) {
      const t = setup({ answer: () => Promise.resolve(snapshot({ status })) });
      await t.deliver('evt_test_s');
      expect(t.users.get('user_1')?.['subscription'] !== undefined, status).toBe(active);
    }
  });

  it('clears the claim when the subscription is cancelled and leaves other claims alone', async () => {
    const t = setup({ initial: { user_1: { admin: true } } });
    await t.deliver('evt_test_1');
    t.state.answer = () => Promise.resolve(snapshot({ status: 'canceled' }));
    t.clock.ms += 60_000;
    await t.deliver('evt_test_2', 'customer.subscription.deleted');
    expect(t.users.get('user_1')).toEqual({ admin: true });
  });

  it('removes the claim of an ended subscription even when the other claims are over 1000 bytes', async () => {
    const big = { notes: 'x'.repeat(1100) };
    const t = setup({ initial: { user_1: { ...big, subscription: true } } });
    t.state.answer = () => Promise.resolve(snapshot({ status: 'canceled' }));
    await t.deliver('evt_test_1', 'customer.subscription.deleted');
    expect(t.users.get('user_1')).toEqual(big);
    expect(t.logs).not.toContainEqual({ code: 'claims_too_large' });
  });

  it('writes nothing for a repeat delivery, and nothing when the claims already match', async () => {
    const t = setup();
    await t.deliver('evt_test_1');
    expect((await t.deliver('evt_test_1')).body).toEqual({ received: true, duplicate: true });
    t.clock.ms += 60_000;
    await t.deliver('evt_test_2'); // a new event for the same state
    expect(t.writes).toHaveLength(1);
  });

  it('does not touch the claim when the stored state was newer (out of order)', async () => {
    const t = setup();
    t.state.answer = () => Promise.resolve(snapshot({ status: 'canceled' }));
    await t.deliver('evt_test_1', 'customer.subscription.deleted');
    t.state.answer = () => Promise.resolve(snapshot({ status: 'active' })); // a stale fetch that still shows active
    t.clock.ms += 60_000;
    await t.deliver('evt_test_2');
    expect(t.users.get('user_1')?.['subscription']).toBeUndefined();
    expect(t.writes.filter(([, c]) => c !== null && 'subscription' in c)).toHaveLength(0);
  });

  it('uses a plan name for a configured price and true otherwise', async () => {
    const t = setup({ config: { plans: { price_test_1: 'pro' } } });
    await t.deliver('evt_test_1');
    expect(t.users.get('user_1')).toEqual({ subscription: 'pro' });
    const other = setup({ config: { plans: { price_other: 'pro' } } });
    await other.deliver('evt_test_1');
    expect(other.users.get('user_1')).toEqual({ subscription: true });
  });

  it('uses the claim name and the active statuses it was configured with', async () => {
    const t = setup({
      config: { claimName: 'billing', activeStatuses: ['active', 'past_due'] },
      answer: () => Promise.resolve(snapshot({ status: 'past_due' })),
    });
    await t.deliver('evt_test_1');
    expect(t.users.get('user_1')).toEqual({ billing: true });
  });

  it('refuses to write claims over 1000 bytes, leaves them as they were and logs a fixed code', async () => {
    const big = { notes: 'x'.repeat(990) };
    const t = setup({ initial: { user_1: big } });
    expect((await t.deliver('evt_test_1')).status).toBe(200);
    expect(t.users.get('user_1')).toEqual(big);
    expect(t.writes).toEqual([]);
    expect(t.logs.at(-1)).toEqual({
      code: 'claims_too_large',
      overByBytes: JSON.stringify({ ...big, subscription: true }).length - 1000,
    });
  });

  it('accepts claims that end up exactly at the limit', async () => {
    const claims = {
      notes: 'x'.repeat(1000 - JSON.stringify({ notes: '', subscription: true }).length),
    };
    const t = setup({ initial: { user_1: claims } });
    await t.deliver('evt_test_1');
    expect(Buffer.byteLength(JSON.stringify(t.users.get('user_1')), 'utf8')).toBe(1000);
  });

  it('skips a user that does not exist in Auth, without failing the event', async () => {
    const t = setup({ initial: {} });
    expect((await t.deliver('evt_test_1')).body).toEqual({ received: true, outcome: 'applied' });
    expect(t.logs.at(-1)).toEqual({ code: 'user_not_found' });
    expect(t.writes).toEqual([]);
  });

  it('answers 500 and records nothing when Auth fails, and the retry sets the claim', async () => {
    const t = setup();
    const real = t.auth.setCustomUserClaims.bind(t.auth);
    let fail = true;
    t.auth.setCustomUserClaims = (uid, claims) =>
      fail ? Promise.reject(new Error('auth down')) : real(uid, claims);
    expect((await t.deliver('evt_test_1')).status).toBe(500);
    expect(t.events.size()).toBe(0);
    fail = false;
    expect((await t.deliver('evt_test_1')).status).toBe(200);
    expect(t.users.get('user_1')).toEqual({ subscription: true });
  });

  it('rejects with the same error, and writes nothing, when Auth fails for a reason other than a missing user', async () => {
    const failure = new Error('auth down');
    const writes: unknown[] = [];
    const hook = createSubscriptionClaims({
      subscriptions: listing(snapshot()),
      auth: {
        getUser: () => Promise.reject(failure),
        setCustomUserClaims: (uid, claims) => {
          writes.push([uid, claims]);
          return Promise.resolve();
        },
      },
    });
    await expect(hook({ ...snapshot(), uid: 'user_1' })).rejects.toBe(failure);
    expect(writes).toEqual([]);
    const coded = Object.assign(new Error('quota'), { code: 'auth/internal-error' });
    const other = createSubscriptionClaims({
      subscriptions: listing(snapshot()),
      auth: { getUser: () => Promise.reject(coded), setCustomUserClaims: () => Promise.resolve() },
    });
    await expect(other({ ...snapshot(), uid: 'user_1' })).rejects.toBe(coded);
  });

  it('is off unless it is passed to the sync: without it no Auth call is made', async () => {
    const events = createMemoryEventStore();
    const fake = fakeAuth({ user_1: {} });
    const handle = createWebhookHandler({
      endpointSecret: FAKE_SECRET,
      store: events,
      now: () => NOW_MS,
      handlers: createSubscriptionHandlers({
        erased: false,
        source: { retrieve: () => Promise.resolve(snapshot()) },
        store: createMemorySubscriptionStore(),
        now: () => NOW_MS,
      }),
    });
    const body = eventBody({
      id: 'evt_test_1',
      type: 'customer.subscription.updated',
      data: { object: { id: 'sub_test_0001' } },
    });
    await handle({
      method: 'POST',
      headers: { 'stripe-signature': header(FAKE_SECRET, Math.floor(NOW_MS / 1000), body) },
      rawBody: body,
    });
    expect(fake.reads).toEqual([]);
    expect(fake.writes).toEqual([]);
  });
});

describe('defineClaimsConfig', () => {
  it('fills the defaults and refuses a bad claim name, a reserved name and a bad auth client', () => {
    expect(defineClaimsConfig({ auth: fakeAuth().auth, subscriptions: listing() })).toMatchObject({
      claimName: 'subscription',
      activeStatuses: ['active', 'trialing'],
    });
    for (const claimName of [
      '',
      'Has Space',
      '1abc',
      'a'.repeat(40),
      'sub',
      'iss',
      'exp',
      'aud',
      'iat',
      'nbf',
      'firebase',
      'admin-x',
    ]) {
      expect(
        () => defineClaimsConfig({ auth: fakeAuth().auth, subscriptions: listing(), claimName }),
        claimName,
      ).toThrow(TypeError);
    }
    expect(() => defineClaimsConfig({ auth: {} as never, subscriptions: listing() })).toThrow(
      TypeError,
    );
    expect(() =>
      defineClaimsConfig({ auth: fakeAuth().auth, subscriptions: listing(), activeStatuses: [] }),
    ).toThrow(TypeError);
    expect(() =>
      defineClaimsConfig({
        auth: fakeAuth().auth,
        subscriptions: listing(),
        plans: { price_a: 'x'.repeat(100) },
      }),
    ).toThrow(TypeError);
  });
});

describe('createSubscriptionClaims without a logger', () => {
  it('still answers when the user is unknown or the claims would be too large', async () => {
    const fake = fakeAuth({ user_1: {} });
    const claims = createSubscriptionClaims({
      auth: fake.auth,
      subscriptions: listing(snapshot()),
    });
    const written = (uid: string) => ({ ...snapshot(), uid });
    await expect(claims(written('user_unknown'))).resolves.toBeUndefined();
    expect(fake.writes).toEqual([]);
    const crowded = fakeAuth({ user_1: { other: 'x'.repeat(1100) } });
    await expect(
      createSubscriptionClaims({ auth: crowded.auth, subscriptions: listing(snapshot()) })(
        written('user_1'),
      ),
    ).resolves.toBeUndefined();
    expect(crowded.writes).toEqual([]);
  });
});
