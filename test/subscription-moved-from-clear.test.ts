import { describe, expect, it } from 'vitest';
import { createSubscriptionHandlers } from '../src/subscriptions/sync.js';
import { setup, snap, subEvent } from './support/unlinked-setup.js';

type Setup = ReturnType<typeof setup>;

/** The same handlers as the setup makes, without the claims hook (a function kit has none). */
function withoutHook(t: Setup) {
  const { erased, source, store, unlinked, now, log } = t.options;
  return createSubscriptionHandlers({ erased, source, store, unlinked, now, log });
}

const run = (
  handlers: Setup['sub'],
  type: 'customer.subscription.updated' = 'customer.subscription.updated',
) => handlers[type](subEvent());

describe('the users a subscription moved from', () => {
  it('are not kept when no hook runs for them', async () => {
    const t = setup();
    const handlers = withoutHook(t);
    t.stripe.set('sub_test_1', snap());
    t.links.set('cus_test_1', 'user_a');
    await run(handlers);
    t.links.set('cus_test_1', 'user_b');
    await run(handlers);
    expect(await t.store.storedUser?.('sub_test_1')).toEqual({
      uid: 'user_b',
      customerId: 'cus_test_1',
    });
  });

  it('are cleared from a record stored earlier by the next write when no hook runs', async () => {
    const t = setup();
    const handlers = withoutHook(t);
    t.stripe.set('sub_test_1', snap());
    t.links.set('cus_test_1', 'user_b');
    await t.store.upsert(
      { ...snap({ uid: 'user_b', status: 'past_due' }), uid: 'user_b', movedFrom: ['user_a'] },
      500,
      await t.store.revision('sub_test_1'),
    );
    await run(handlers);
    expect(await t.store.storedUser?.('sub_test_1')).toEqual({
      uid: 'user_b',
      customerId: 'cus_test_1',
    });
  });

  it('are still settled after the hook has run for them', async () => {
    const t = setup();
    const ran: string[] = [];
    const handlers = createSubscriptionHandlers({
      ...t.options,
      afterWrite: (s) => {
        ran.push(s.uid);
        return Promise.resolve();
      },
    });
    t.stripe.set('sub_test_1', snap());
    t.links.set('cus_test_1', 'user_a');
    await run(handlers);
    t.links.set('cus_test_1', 'user_b');
    await run(handlers);
    expect(ran).toEqual(['user_a', 'user_b', 'user_a']);
    expect(await t.store.storedUser?.('sub_test_1')).toEqual({
      uid: 'user_b',
      customerId: 'cus_test_1',
    });
  });

  it('are settled when the stored state is final and the write is skipped', async () => {
    // Stripe never revives a canceled subscription, but a record already canceled must not keep a waiting user for ever
    const t = setup();
    const ran: string[] = [];
    const handlers = createSubscriptionHandlers({
      ...t.options,
      afterWrite: (s) => {
        ran.push(s.uid);
        return Promise.resolve();
      },
    });
    t.stripe.set('sub_test_1', snap());
    t.links.set('cus_test_1', 'user_b');
    await t.store.upsert(
      { ...snap({ status: 'canceled' }), uid: 'user_b', movedFrom: ['user_a'] },
      500,
      await t.store.revision('sub_test_1'),
    );
    const result = await run(handlers);
    expect(result).toBeUndefined();
    expect(t.logs.at(-1)?.code).toBe('skipped_terminal');
    expect(ran).toEqual(['user_a']);
    expect(await t.store.storedUser?.('sub_test_1')).toEqual({
      uid: 'user_b',
      customerId: 'cus_test_1',
    });
  });

  it('are left in place when the hook fails for them, so a delivery again reaches them', async () => {
    const t = setup();
    let fail = true;
    const handlers = createSubscriptionHandlers({
      ...t.options,
      afterWrite: (s) =>
        fail && s.uid === 'user_a' ? Promise.reject(new Error('hook')) : Promise.resolve(),
    });
    t.stripe.set('sub_test_1', snap());
    t.links.set('cus_test_1', 'user_b');
    await t.store.upsert(
      { ...snap({ status: 'canceled' }), uid: 'user_b', movedFrom: ['user_a'] },
      500,
      await t.store.revision('sub_test_1'),
    );
    await expect(run(handlers)).rejects.toThrow('hook');
    expect(await t.store.storedUser?.('sub_test_1')).toMatchObject({ movedFrom: ['user_a'] });
    fail = false;
    await run(handlers);
    expect(await t.store.storedUser?.('sub_test_1')).toEqual({
      uid: 'user_b',
      customerId: 'cus_test_1',
    });
  });
});
