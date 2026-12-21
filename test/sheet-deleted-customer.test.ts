import { describe, expect, it } from 'vitest';
import { customerIdempotencyKey } from '../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createPaymentSheet } from '../src/payment-sheet/create-payment-sheet.js';
import { createFakePaymentSheetStripe } from './support/fake-payment-sheet-stripe.js';
import { createSubscriptionSheet } from '../src/payment-sheet/create-subscription-sheet.js';
import { createFakeSubscriptionSheetStripe } from './support/fake-subscription-sheet-stripe.js';
import { PRICE, UID } from './support/subscription-sheet-setup.js';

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

async function paymentSheet(deleted: boolean) {
  const fake = createFakePaymentSheetStripe();
  const store = await storeWithOld();
  const sheet = createPaymentSheet({
    erased: false,
    store,
    prices: { price_oneoff1: 'payment' },
    stripe: {
      ...fake.client,
      customers: { ...fake.client.customers, retrieve: retrieve(deleted) },
      ephemeralKeys: {
        create: (params, options) =>
          gone(params.customer, () => fake.client.ephemeralKeys.create(params, options)),
      },
    },
  });
  return { ...fake, store, run: () => sheet({ uid: UID, priceId: 'price_oneoff1' }) };
}

describe('a stored customer that was deleted in Stripe', () => {
  it('is replaced by the payment sheet', async () => {
    const t = await paymentSheet(true);
    expect(await t.run()).toMatchObject({ ok: true, customerId: 'cus_fake1' });
    expect(await t.store.get(UID)).toBe('cus_fake1');
    expect(t.customerCalls.map((c) => c.idempotencyKey)).toEqual([
      `${customerIdempotencyKey(UID)}-after-${OLD}`,
    ]);
    expect(t.intentCalls.map((c) => c.customer)).toEqual(['cus_fake1']);
  });

  it('is kept by the payment sheet when Stripe does not say it is deleted', async () => {
    const t = await paymentSheet(false);
    expect(await t.run()).toEqual({ ok: false, code: 'upstream_error' });
    expect(await t.store.get(UID)).toBe(OLD);
    expect(t.customerCalls).toHaveLength(0);
  });

  it.each([
    [true, { ok: true, customerId: 'cus_fake1' }, 'cus_fake1'],
    [false, { ok: false, code: 'upstream_error' }, OLD],
  ])('is handled by the subscription sheet (deleted: %s)', async (deleted, answer, stored) => {
    const store = await storeWithOld();
    const { client } = createFakeSubscriptionSheetStripe();
    const sheet = createSubscriptionSheet({
      erased: false,
      store,
      prices: { [PRICE]: 'subscription' },
      stripe: {
        ...client,
        customers: { ...client.customers, retrieve: retrieve(deleted) },
        checkout: {
          sessions: {
            ...client.checkout.sessions,
            list: (params) => gone(params.customer, () => client.checkout.sessions.list(params)),
          },
        },
      },
    });
    expect(await sheet({ uid: UID, priceId: PRICE })).toMatchObject(answer);
    expect(await store.get(UID)).toBe(stored);
  });
});
