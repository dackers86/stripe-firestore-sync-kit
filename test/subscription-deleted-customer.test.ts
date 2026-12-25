import { describe, expect, it } from 'vitest';
import { createMemorySubscriptionStore } from '../src/subscriptions/memory-store.js';
import { createSubscriptionHandlers, syncSubscription } from '../src/subscriptions/sync.js';
import { toSnapshot } from '../src/subscriptions/stripe-source.js';
import type { SubscriptionSnapshot, SubscriptionStore } from '../src/subscriptions/types.js';
import { createMemoryErasedStore } from '../src/erasure/erased-memory-store.js';
import { snap, setup, subEvent } from './support/unlinked-setup.js';

/** What Stripe answers for a subscription whose customer was deleted: no user id is readable any more. */
const deletedCustomer = (over: Partial<SubscriptionSnapshot> = {}) =>
  snap({ uid: undefined, customerDeleted: true, ...over });

describe('a subscription whose customer was deleted', () => {
  it('marks the snapshot when the customer is deleted, and only then', () => {
    const base = {
      id: 'sub_test_1',
      status: 'canceled',
      metadata: {},
      items: { data: [] },
      cancel_at_period_end: false,
      livemode: false,
    };
    expect(
      toSnapshot({ ...base, customer: { id: 'cus_test_1', deleted: true } }).customerDeleted,
    ).toBe(true);
    expect(
      toSnapshot({ ...base, customer: { id: 'cus_test_1', metadata: {} } }).customerDeleted,
    ).toBe(undefined);
    expect(toSnapshot({ ...base, customer: 'cus_test_1' }).customerDeleted).toBe(undefined);
  });

  it('keeps the stored user, writes the cancellation and runs the hook', async () => {
    const t = setup();
    t.links.set('cus_test_1', 'user_1');
    t.stripe.set('sub_test_1', snap());
    await t.sub['customer.subscription.updated'](subEvent());
    expect(t.store.get('sub_test_1')).toMatchObject({ uid: 'user_1', status: 'active' });
    t.hooked.length = 0;
    // the customer is deleted: Stripe cancels the subscription and the link is gone
    t.links.clear();
    t.stripe.set('sub_test_1', deletedCustomer({ status: 'canceled' }));
    expect(await t.sub['customer.subscription.deleted'](subEvent())).toBeUndefined();
    expect(t.store.get('sub_test_1')).toMatchObject({ uid: 'user_1', status: 'canceled' });
    expect(t.hooked).toEqual(['sub_test_1']);
    expect((await t.unlinked.list(5)).records).toEqual([]);
  });

  it('does the same when the user id was removed from the customer', async () => {
    const t = setup();
    t.links.set('cus_test_1', 'user_1');
    t.stripe.set('sub_test_1', snap());
    await t.sub['customer.subscription.updated'](subEvent());
    t.links.clear();
    t.stripe.set('sub_test_1', snap({ status: 'canceled' }));
    await t.sub['customer.subscription.deleted'](subEvent());
    expect(t.store.get('sub_test_1')).toMatchObject({ uid: 'user_1', status: 'canceled' });
  });

  it('does not use a stored user of another customer', async () => {
    const t = setup();
    t.links.set('cus_test_1', 'user_1');
    t.stripe.set('sub_test_1', snap());
    await t.sub['customer.subscription.updated'](subEvent());
    t.links.clear();
    t.stripe.set('sub_test_1', snap({ customerId: 'cus_test_2', status: 'canceled' }));
    expect(await t.sub['customer.subscription.updated'](subEvent())).toEqual({ skipped: 'no_uid' });
    expect(t.store.get('sub_test_1')).toMatchObject({ uid: 'user_1', status: 'active' });
  });

  it('does not write for an erased user', async () => {
    const t = setup();
    t.links.set('cus_test_1', 'user_1');
    t.stripe.set('sub_test_1', snap());
    await t.sub['customer.subscription.updated'](subEvent());
    t.links.clear();
    t.stripe.set('sub_test_1', deletedCustomer({ status: 'canceled' }));
    t.hooked.length = 0;
    const erasedUsers = createMemoryErasedStore();
    await erasedUsers.mark('user_1');
    const erased = createSubscriptionHandlers({ ...t.options, erased: erasedUsers });
    expect(await erased['customer.subscription.deleted'](subEvent())).toEqual({
      skipped: 'user_erased',
    });
    expect(t.store.get('sub_test_1')?.status).toBe('active');
    expect(t.hooked).toEqual([]);
  });

  it('still ends as no_uid when nothing is stored', async () => {
    const t = setup();
    t.stripe.set('sub_test_1', deletedCustomer({ status: 'canceled' }));
    expect(await t.sub['customer.subscription.deleted'](subEvent())).toEqual({ skipped: 'no_uid' });
    expect(t.store.size()).toBe(0);
    expect(t.hooked).toEqual([]);
  });

  it('works with a store that has no stored-user read, as before', async () => {
    const t = setup();
    const full = createMemorySubscriptionStore();
    const plain: SubscriptionStore = {
      revision: (id) => full.revision(id),
      upsert: (snapshot, fetchedAtMs, expected) => full.upsert(snapshot, fetchedAtMs, expected),
      listForUser: (uid, limit) => full.listForUser(uid, limit),
    };
    t.links.set('cus_test_1', 'user_1');
    t.stripe.set('sub_test_1', snap());
    const options = { ...t.options, store: plain };
    await syncSubscription(options, 'sub_test_1');
    t.links.clear();
    t.stripe.set('sub_test_1', deletedCustomer({ status: 'canceled' }));
    expect(await syncSubscription(options, 'sub_test_1')).toBe('no_uid');
  });
});

describe('a deleted customer is not kept as an unlinked subscription', () => {
  it('writes nothing to the unlinked store, and removes a record that is there', async () => {
    const t = setup();
    t.stripe.set('sub_test_1', snap());
    await t.sub['customer.subscription.updated'](subEvent());
    expect((await t.unlinked.list(5)).records).toHaveLength(1);
    t.stripe.set('sub_test_1', deletedCustomer({ status: 'canceled' }));
    expect(await t.sub['customer.subscription.deleted'](subEvent())).toEqual({ skipped: 'no_uid' });
    expect((await t.unlinked.list(5)).records).toEqual([]);
    expect(t.logs.at(-1)).toEqual({ code: 'no_uid', subscriptionId: 'sub_test_1' });
  });

  it('writes nothing for a late cancellation after erasure', async () => {
    const t = setup();
    t.stripe.set('sub_test_1', deletedCustomer({ status: 'canceled' }));
    await t.sub['customer.subscription.deleted'](subEvent());
    expect((await t.unlinked.list(5)).records).toEqual([]);
  });

  it('still keeps a subscription of a live customer with no user', async () => {
    const t = setup();
    t.stripe.set('sub_test_1', snap());
    await t.sub['customer.subscription.updated'](subEvent());
    expect((await t.unlinked.list(5)).records).toHaveLength(1);
  });
});
