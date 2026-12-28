import { describe, expect, it, vi } from 'vitest';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { ErasureIncompleteError, createUserErasure } from '../src/erasure/erase-user.js';
import type { ErasureStripeClient } from '../src/erasure/types.js';
import { createFakeErasureDb } from './support/fake-erasure-db.js';
import { createFakeBillingStripe } from './support/fake-billing-stripe.js';

const UID = 'uid-fake-001';
const OTHER = 'uid-fake-002';

/** A Stripe account with the given customers, each naming a user in its metadata, and a billing client that can search them. */
function account(customers: Record<string, string>) {
  const fake = createFakeBillingStripe();
  const searched: string[] = [];
  const client: ErasureStripeClient = {
    ...fake.client,
    customers: {
      ...fake.client.customers,
      findByFirebaseUid: (uid) => {
        searched.push(uid);
        return Promise.resolve(
          Object.entries(customers)
            .filter(([, owner]) => owner === uid)
            .map(([id]) => ({ id })),
        );
      },
    },
  };
  return { fake, client, searched };
}

async function run(client: ErasureStripeClient, mapped?: string, over = {}) {
  const store = createMemoryCustomerStore();
  if (mapped !== undefined) await store.putIfAbsent(UID, mapped);
  const db = createFakeErasureDb();
  const erase = createUserErasure({ erased: false, db, store, stripe: client, ...over });
  return { db, store, erase };
}

describe('createUserErasure: a customer found by the user id in its metadata', () => {
  it('ends billing for a customer that has no mapping', async () => {
    const a = account({ cus_lost1: UID });
    a.fake.add('subscription', 'sub_lost1', 'cus_lost1', 'active');
    const s = await run(a.client);
    const summary = await s.erase({ data: { uid: UID } });
    expect(summary).toMatchObject({ subscriptionsCanceled: 1, mappingRemoved: false });
    expect(a.fake.status('sub_lost1')).toBe('canceled');
    expect(a.searched).toEqual([UID]);
  });

  it('deletes that customer too when asked to, and no other customer', async () => {
    const a = account({ cus_lost1: UID, cus_other1: OTHER });
    const s = await run(a.client, undefined, { deleteStripeCustomer: true });
    const summary = await s.erase({ data: { uid: UID } });
    expect(summary).toMatchObject({ stripeCustomersDeleted: 1 });
    expect([...a.fake.deleted]).toEqual(['cus_lost1']);
  });

  it('erases a user with one mapped customer as before, and does not act twice on a customer that is both mapped and found', async () => {
    const a = account({ cus_mapped1: UID });
    a.fake.add('subscription', 'sub_mapped1', 'cus_mapped1', 'active');
    const s = await run(a.client, 'cus_mapped1');
    const summary = await s.erase({ data: { uid: UID } });
    expect(summary).toMatchObject({ subscriptionsCanceled: 1, mappingRemoved: true });
    expect(a.fake.calls.filter((c) => c.startsWith('subscription.cancel'))).toEqual([
      'subscription.cancel sub_mapped1',
    ]);
  });

  it('works with a client that cannot search, as before', async () => {
    const fake = createFakeBillingStripe();
    fake.add('subscription', 'sub_1', 'cus_mapped1', 'active');
    const s = await run(fake.client, 'cus_mapped1');
    expect(await s.erase({ data: { uid: UID } })).toMatchObject({ subscriptionsCanceled: 1 });
  });

  it('stops with nothing removed and the mapping kept when the search fails, so a retry finishes', async () => {
    const a = account({});
    const find = vi.fn().mockRejectedValueOnce(new Error('rate limited sk_test_abc'));
    const client: ErasureStripeClient = {
      ...a.client,
      customers: { ...a.client.customers, findByFirebaseUid: find },
    };
    const s = await run(client, 'cus_mapped1');
    const failure: unknown = await s.erase({ data: { uid: UID } }).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(ErasureIncompleteError);
    expect((failure as ErasureIncompleteError).steps).toEqual(['discovery']);
    expect(await s.store.get(UID)).toBe('cus_mapped1');
  });

  it('ignores an answer that is not a customer id', async () => {
    const a = account({ 'not-an-id': UID });
    const s = await run(a.client);
    expect(await s.erase({ data: { uid: UID } })).toMatchObject({ subscriptionsCanceled: 0 });
  });
});
