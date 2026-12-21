import { describe, expect, it } from 'vitest';
import { createCheckoutSession, customerIdempotencyKey } from '../src/checkout/create-session.js';
import { createFirestoreCustomerStore } from '../src/checkout/firestore-customer-store.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import type { StripeClient } from '../src/checkout/types.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';
import { createFakeStripe } from './support/fake-stripe.js';

const PAY = 'price_fakePayment1';
const SUB = 'price_fakeSubscription1';
const UID = 'uid-fake-001';
const OLD = 'cus_deleted1';

/** What Stripe test mode answers for a customer that was deleted (seen on 21 Dec 2026). */
const noSuchCustomer = () =>
  Object.assign(new Error('No such customer'), {
    statusCode: 400,
    code: 'resource_missing',
    param: 'customer',
  });

function setup(deleted: boolean | Error) {
  const fake = createFakeStripe();
  const retrieved: string[] = [];
  const gone = <T>(customer: string, call: () => Promise<T>) =>
    customer === OLD ? Promise.reject(noSuchCustomer()) : call();
  const client: StripeClient = {
    ...fake.client,
    customers: {
      create: (params, options) => fake.client.customers.create(params, options),
      retrieve(id) {
        retrieved.push(id);
        return deleted instanceof Error ? Promise.reject(deleted) : Promise.resolve({ deleted });
      },
    },
    checkout: {
      sessions: {
        ...fake.client.checkout.sessions,
        create: (params, options) =>
          gone(params.customer, () => fake.client.checkout.sessions.create(params, options)),
        list: (params) => gone(params.customer, () => fake.client.checkout.sessions.list(params)),
      },
    },
  };
  const store = createMemoryCustomerStore();
  const checkout = createCheckoutSession({
    stripe: client,
    store,
    prices: { [PAY]: 'payment', [SUB]: 'subscription' },
    successUrls: ['https://app.example.test/done'],
    cancelUrls: ['https://app.example.test/cancel'],
  });
  return { ...fake, store, retrieved, checkout };
}

describe('a stored customer that was deleted in Stripe', () => {
  it.each([PAY, SUB])('is replaced and the sale goes through for %s', async (priceId) => {
    const s = setup(true);
    await s.store.putIfAbsent(UID, OLD);
    expect(await s.checkout({ uid: UID, priceId })).toMatchObject({ ok: true });
    expect(await s.store.get(UID)).toBe('cus_fake1');
    expect(s.customerCalls.map((c) => c.idempotencyKey)).toEqual([
      `${customerIdempotencyKey(UID)}-after-${OLD}`,
    ]);
    expect(s.sessionCalls.at(-1)?.customer).toBe('cus_fake1');
  });

  it.each([
    ['Stripe does not say it is deleted', false],
    ['Stripe does not know it, as with a key of the other mode', noSuchCustomer()],
  ] as const)('is kept when %s', async (_, deleted) => {
    const s = setup(deleted);
    await s.store.putIfAbsent(UID, OLD);
    expect(await s.checkout({ uid: UID, priceId: PAY })).toEqual({
      ok: false,
      code: 'upstream_error',
    });
    expect(await s.store.get(UID)).toBe(OLD);
    expect(s.customerCalls).toHaveLength(0);
  });
});

describe.each([
  ['memory', () => createMemoryCustomerStore()],
  ['Firestore', () => createFirestoreCustomerStore(createFakePaymentDb())],
])('replace on the %s customer store', (_, make) => {
  it('writes only while the old id is still recorded', async () => {
    const store = make();
    expect(await store.replace?.(UID, OLD, 'cus_new1')).toBeUndefined();
    expect(await store.get(UID)).toBeUndefined();
    await store.putIfAbsent(UID, OLD);
    expect(await store.replace?.(UID, OLD, 'cus_new1')).toBe('cus_new1');
    expect(await store.replace?.(UID, OLD, 'cus_new2')).toBe('cus_new1');
    expect(await store.get(UID)).toBe('cus_new1');
  });
});
