import { describe, expect, it } from 'vitest';
import { createSubscriptionHandlers } from '../src/subscriptions/sync.js';
import { event, setup, snap, subEvent } from './support/unlinked-setup.js';

describe('a subscription with no user link is kept', () => {
  it('keeps the subscription, logs no_uid with a count, and skips the event', async () => {
    const t = setup();
    t.stripe.set('sub_test_1', snap());
    expect(await t.sub['customer.subscription.updated'](subEvent())).toEqual({
      skipped: 'no_uid',
    });
    expect(t.store.size()).toBe(0);
    expect((await t.unlinked.list(5)).records).toMatchObject([
      { id: 'sub_test_1', customerId: 'cus_test_1', status: 'active' },
    ]);
    expect(t.logs).toEqual([{ code: 'no_uid', subscriptionId: 'sub_test_1', unlinkedCount: 1 }]);
  });

  it('stores it at once when the link exists before the event, and keeps no record', async () => {
    const t = setup();
    t.links.set('cus_test_1', 'user_1');
    t.stripe.set('sub_test_1', snap());
    expect(await t.sub['customer.subscription.updated'](subEvent())).toBeUndefined();
    expect(t.store.get('sub_test_1')?.uid).toBe('user_1');
    expect((await t.unlinked.list(5)).records).toEqual([]);
  });

  it('removes the record when the subscription is stored with a user by its own event, or when Stripe no longer has it', async () => {
    const t = setup();
    t.stripe.set('sub_test_1', snap());
    t.stripe.set('sub_test_2', snap({ id: 'sub_test_2' }));
    await t.sub['customer.subscription.updated'](subEvent('sub_test_1'));
    await t.sub['customer.subscription.updated'](subEvent('sub_test_2'));
    t.links.set('cus_test_1', 'user_1');
    await t.sub['customer.subscription.updated'](subEvent('sub_test_1'));
    t.stripe.delete('sub_test_2');
    await t.sub['customer.subscription.deleted'](
      event('customer.subscription.deleted', { id: 'sub_test_2' }),
    );
    expect((await t.unlinked.list(5)).records).toEqual([]);
  });

  it('without an unlinked store a subscription with no user is only logged and skipped, as before', async () => {
    const t = setup();
    t.stripe.set('sub_test_1', snap());
    const handlers = createSubscriptionHandlers({ ...t.options, unlinked: undefined as never });
    expect(await handlers['customer.subscription.updated'](subEvent())).toEqual({
      skipped: 'no_uid',
    });
    expect(t.logs.at(-1)).toEqual({ code: 'no_uid', subscriptionId: 'sub_test_1' });
  });
});
