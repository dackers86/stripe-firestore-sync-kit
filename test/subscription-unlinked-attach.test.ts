import { describe, expect, it } from 'vitest';
import { composeHandlers } from '../src/webhook/compose.js';
import {
  attachUnlinkedSubscriptions,
  countUnlinkedSubscriptions,
  createUnlinkedAttachHandlers,
  MAX_ATTACH,
} from '../src/subscriptions/unlinked.js';
import { createMemoryUnlinkedStore } from '../src/subscriptions/unlinked-memory-store.js';
import type { WebhookEvent } from '../src/webhook/handler.js';
import {
  customerEvent,
  event,
  setup as baseSetup,
  snap,
  subEvent,
} from './support/unlinked-setup.js';

function setup() {
  const t = baseSetup();
  return { ...t, attach: createUnlinkedAttachHandlers(t.options) };
}

describe('unlinked subscriptions are attached when the link appears', () => {
  it('attaches it when the customer is later linked: stored with the user, hook run, record removed', async () => {
    const t = setup();
    t.stripe.set('sub_test_1', snap());
    await t.sub['customer.subscription.updated'](subEvent());
    t.links.set('cus_test_1', 'user_1');
    expect(await t.attach['customer.updated'](customerEvent())).toBeUndefined();
    expect(t.store.get('sub_test_1')).toMatchObject({ uid: 'user_1', status: 'active' });
    expect(t.hooked).toEqual(['sub_test_1']);
    expect((await t.unlinked.list(5)).records).toEqual([]);
  });

  it('attaches on customer.created as well', async () => {
    const t = setup();
    t.stripe.set('sub_test_1', snap());
    await t.sub['customer.subscription.updated'](subEvent());
    t.links.set('cus_test_1', 'user_1');
    await t.attach['customer.created'](customerEvent('cus_test_1', 'customer.created'));
    expect(t.store.get('sub_test_1')?.uid).toBe('user_1');
  });

  it('keeps the record while the link never appears, and a customer event changes nothing', async () => {
    const t = setup();
    t.stripe.set('sub_test_1', snap());
    await t.sub['customer.subscription.updated'](subEvent());
    expect(await t.attach['customer.updated'](customerEvent())).toEqual({
      skipped: 'still_unlinked',
    });
    expect(t.store.size()).toBe(0);
    expect((await t.unlinked.list(5)).records).toHaveLength(1);
  });

  it('attaches every unlinked subscription of the customer and leaves another customer alone', async () => {
    const t = setup();
    t.stripe.set('sub_test_1', snap({ id: 'sub_test_1' }));
    t.stripe.set('sub_test_2', snap({ id: 'sub_test_2', status: 'trialing' }));
    t.stripe.set('sub_test_3', snap({ id: 'sub_test_3', customerId: 'cus_test_2' }));
    for (const id of ['sub_test_1', 'sub_test_2', 'sub_test_3'])
      await t.sub['customer.subscription.updated'](subEvent(id));
    t.links.set('cus_test_1', 'user_1');
    await t.attach['customer.updated'](customerEvent());
    expect(t.store.size()).toBe(2);
    expect(t.store.get('sub_test_2')?.status).toBe('trialing');
    expect((await t.unlinked.list(5)).records.map((r) => r.id)).toEqual(['sub_test_3']);
  });

  it('is idempotent: attaching again, or replaying the events, changes nothing', async () => {
    const t = setup();
    t.stripe.set('sub_test_1', snap());
    await t.sub['customer.subscription.updated'](subEvent());
    t.links.set('cus_test_1', 'user_1');
    await t.attach['customer.updated'](customerEvent());
    const stored = t.store.get('sub_test_1');
    expect(await t.attach['customer.updated'](customerEvent())).toEqual({
      skipped: 'no_unlinked',
    });
    await t.sub['customer.subscription.updated'](subEvent());
    expect(t.store.size()).toBe(1);
    expect(t.store.get('sub_test_1')?.uid).toBe(stored?.uid);
    expect((await t.unlinked.list(5)).records).toEqual([]);
  });

  it('keeps the newer state when events arrive out of order', async () => {
    const t = setup();
    t.stripe.set('sub_test_1', snap({ status: 'incomplete' }));
    await t.sub['customer.subscription.updated'](subEvent());
    t.stripe.set('sub_test_1', snap({ status: 'active' }));
    await t.sub['customer.subscription.updated'](subEvent());
    expect((await t.unlinked.list(5)).records[0]?.status).toBe('active');
    t.links.set('cus_test_1', 'user_1');
    t.stripe.set('sub_test_1', snap({ status: 'canceled' }));
    await t.attach['customer.updated'](customerEvent());
    expect(t.store.get('sub_test_1')?.status).toBe('canceled');
    // a late event for an older fetch cannot bring the older state back
    const late = createMemoryUnlinkedStore();
    await late.put({
      id: 'sub_test_1',
      customerId: 'cus_test_1',
      status: 'active',
      priceIds: [],
      observedAtMs: 500,
    });
    expect(
      await late.put({
        id: 'sub_test_1',
        customerId: 'cus_test_1',
        status: 'incomplete',
        priceIds: [],
        observedAtMs: 100,
      }),
    ).toBe('skipped_older');
  });

  it('leaves the record in place when the write or the hook fails, so the next attach tries again', async () => {
    const t = setup();
    t.stripe.set('sub_test_1', snap());
    await t.sub['customer.subscription.updated'](subEvent());
    t.links.set('cus_test_1', 'user_1');
    let fail = true;
    const failing = {
      ...t.options,
      afterWrite: () => (fail ? Promise.reject(new Error('auth down')) : Promise.resolve()),
    };
    await expect(attachUnlinkedSubscriptions(failing, 'cus_test_1')).rejects.toThrow('auth down');
    expect((await t.unlinked.list(5)).records).toHaveLength(1);
    fail = false;
    expect(await attachUnlinkedSubscriptions(failing, 'cus_test_1')).toEqual({
      attached: 1,
      remaining: 0,
      truncated: false,
    });
  });

  it('joins with other handlers of the same event type', async () => {
    const t = setup();
    const seen: string[] = [];
    const handlers = composeHandlers(t.attach, {
      'customer.updated': (e: WebhookEvent) => {
        seen.push(e.type);
        return Promise.resolve();
      },
    });
    t.stripe.set('sub_test_1', snap());
    await t.sub['customer.subscription.updated'](subEvent());
    t.links.set('cus_test_1', 'user_1');
    await handlers['customer.updated']?.(customerEvent());
    expect(seen).toEqual(['customer.updated']);
    expect(t.store.get('sub_test_1')?.uid).toBe('user_1');
  });
});

describe('the attach handlers and the count', () => {
  it('skip an event that does not name a customer and refuse a bad customer id', async () => {
    const t = setup();
    for (const bad of [event('customer.updated', {}), event('customer.updated', { id: 'x' })]) {
      expect(await t.attach['customer.updated'](bad)).toEqual({ skipped: 'no_customer_id' });
    }
    await expect(attachUnlinkedSubscriptions(t.options, 'nope')).rejects.toThrow(TypeError);
  });

  it('refuse a store that cannot do the work', () => {
    const t = setup();
    expect(() => createUnlinkedAttachHandlers({ ...t.options, unlinked: {} as never })).toThrow(
      TypeError,
    );
  });

  it('read at most MAX_ATTACH records of a customer and say when there are more', async () => {
    const t = setup();
    for (let i = 0; i < MAX_ATTACH + 1; i += 1) {
      await t.unlinked.put({
        id: `sub_test_${String(i)}`,
        customerId: 'cus_test_1',
        status: 'active',
        priceIds: [],
        observedAtMs: 1,
      });
    }
    const result = await attachUnlinkedSubscriptions(t.options, 'cus_test_1');
    expect(result).toEqual({ attached: MAX_ATTACH, remaining: 0, truncated: true });
  });

  it('count the unlinked subscriptions up to a limit, as a number only', async () => {
    const t = setup();
    expect(await countUnlinkedSubscriptions(t.unlinked)).toEqual({ count: 0, atLeast: false });
    for (const id of ['sub_test_1', 'sub_test_2', 'sub_test_3']) {
      await t.unlinked.put({
        id,
        customerId: 'cus_test_1',
        status: 'active',
        priceIds: [],
        observedAtMs: 1,
      });
    }
    expect(await countUnlinkedSubscriptions(t.unlinked)).toEqual({ count: 3, atLeast: false });
    expect(await countUnlinkedSubscriptions(t.unlinked, 2)).toEqual({ count: 2, atLeast: true });
  });
});
