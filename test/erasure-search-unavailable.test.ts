import { describe, expect, it, vi } from 'vitest';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createUserErasure, ErasureIncompleteError } from '../src/erasure/erase-user.js';
import { CustomerSearchUnavailableError } from '../src/erasure/search-unavailable.js';
import type { ErasureLogEntry } from '../src/erasure/erase-user.js';
import type { ErasureStripeClient } from '../src/erasure/types.js';
import { createFakeErasureDb } from './support/fake-erasure-db.js';
import { createFakeBillingStripe } from './support/fake-billing-stripe.js';

const UID = 'uid-fake-001';

function setup(find: ErasureStripeClient['customers']['findByFirebaseUid'], over = {}) {
  const fake = createFakeBillingStripe();
  fake.add('subscription', 'sub_mapped1', 'cus_mapped1', 'active');
  const client: ErasureStripeClient = {
    ...fake.client,
    customers: {
      ...fake.client.customers,
      ...(find === undefined ? {} : { findByFirebaseUid: find }),
    },
  };
  const store = createMemoryCustomerStore();
  const logs: ErasureLogEntry[] = [];
  const erase = createUserErasure({
    erased: false,
    db: createFakeErasureDb(),
    store,
    stripe: client,
    log: (entry) => logs.push(entry),
    ...over,
  });
  return { fake, store, erase, logs };
}

const refused = () => Promise.reject(new CustomerSearchUnavailableError());

describe('createUserErasure where Stripe has no customer search', () => {
  it('goes on with the customers the mapping proves, and says the search was not available', async () => {
    const s = setup(refused);
    await s.store.putIfAbsent(UID, 'cus_mapped1');
    const summary = await s.erase({ data: { uid: UID } });
    expect(summary).toMatchObject({
      subscriptionsCanceled: 1,
      mappingRemoved: true,
      customerSearchUnavailable: true,
    });
    expect(s.fake.status('sub_mapped1')).toBe('canceled');
    expect(s.logs).toContainEqual({ code: 'customer_search_unavailable' });
    expect(s.logs.at(-1)).toMatchObject({ code: 'erasure_done' });
  });

  it('still stops with nothing removed on a temporary fault, so a retry finishes', async () => {
    const s = setup(() =>
      Promise.reject(Object.assign(new Error('rate limited'), { statusCode: 429 })),
    );
    await s.store.putIfAbsent(UID, 'cus_mapped1');
    const failure: unknown = await s.erase({ data: { uid: UID } }).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(ErasureIncompleteError);
    expect((failure as ErasureIncompleteError).steps).toEqual(['discovery']);
    expect(s.fake.status('sub_mapped1')).toBe('active');
    expect(await s.store.get(UID)).toBe('cus_mapped1');
  });

  it('reports a working search as available', async () => {
    const s = setup(() => Promise.resolve([]));
    await s.store.putIfAbsent(UID, 'cus_mapped1');
    expect(await s.erase({ data: { uid: UID } })).toMatchObject({
      customerSearchUnavailable: false,
    });
    expect(s.logs.map((l) => l.code)).toEqual(['erasure_done']);
  });

  it('does not call the search when it is switched off, and says nothing about it', async () => {
    const find = vi.fn().mockResolvedValue([]);
    const s = setup(find, { customerSearch: false });
    await s.store.putIfAbsent(UID, 'cus_mapped1');
    expect(await s.erase({ data: { uid: UID } })).toMatchObject({
      subscriptionsCanceled: 1,
      customerSearchUnavailable: false,
    });
    expect(find).not.toHaveBeenCalled();
    expect(s.logs.map((l) => l.code)).toEqual(['erasure_done']);
  });

  it('refuses a switch that is not a boolean', () => {
    expect(() => setup(undefined, { customerSearch: 'off' })).toThrow(TypeError);
  });
});
