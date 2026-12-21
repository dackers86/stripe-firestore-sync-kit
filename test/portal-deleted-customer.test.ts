import { describe, expect, it } from 'vitest';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createPortalSession } from '../src/portal/create-session.js';
import { createFakePortalStripe } from './support/fake-portal-stripe.js';
import { UID } from './support/subscription-sheet-setup.js';

const OLD = 'cus_deleted1';

/** What Stripe test mode answers for a customer that was deleted (seen on 21 Dec 2026). */
const noSuchCustomer = () =>
  Object.assign(new Error('No such customer'), {
    statusCode: 400,
    code: 'resource_missing',
    param: 'customer',
  });
const gone = <T>(customer: string | undefined, call: () => Promise<T>) =>
  customer === OLD ? Promise.reject(noSuchCustomer()) : call();
const retrieve = (deleted: boolean) => () => Promise.resolve({ deleted });

async function storeWithOld() {
  const store = createMemoryCustomerStore();
  await store.putIfAbsent(UID, OLD);
  return store;
}

describe('a stored customer that was deleted in Stripe, in the portal', () => {
  it.each([
    [true, 'no_customer'],
    [false, 'upstream_error'],
  ])('gets a clear answer from the portal (deleted: %s)', async (deleted, code) => {
    const fake = createFakePortalStripe();
    const store = await storeWithOld();
    const portal = createPortalSession({
      erased: false,
      store,
      returnUrls: ['https://app.example.test/account'],
      stripe: {
        ...fake.client,
        customers: { retrieve: retrieve(deleted) },
        billingPortal: {
          sessions: {
            create: (params) => gone(params.customer, () => Promise.reject(new Error())),
          },
        },
      },
    });
    expect(await portal({ uid: UID })).toEqual({ ok: false, code });
    expect(await store.get(UID)).toBe(OLD);
  });
});
