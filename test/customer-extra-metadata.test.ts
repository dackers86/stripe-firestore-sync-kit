import { describe, expect, it } from 'vitest';
import { createCustomerOnUserCreated } from '../src/auth/customer-on-user-created.js';
import {
  customerIdempotencyKey,
  defineCheckoutConfig,
  ensureCustomer,
  replaceDeletedCustomer,
} from '../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createPaymentSheet } from '../src/payment-sheet/create-payment-sheet.js';
import { createSubscriptionSheet } from '../src/payment-sheet/create-subscription-sheet.js';
import { createFakePaymentSheetStripe } from './support/fake-payment-sheet-stripe.js';
import { createFakeStripe } from './support/fake-stripe.js';
import { createFakeSubscriptionSheetStripe } from './support/fake-subscription-sheet-stripe.js';
import { PRICE, UID } from './support/subscription-sheet-setup.js';

const userEvent = { id: 'evt-auth-1', data: { uid: 'user_1' } };

describe('customerMetadata', () => {
  it('is sent with the user id on a new customer, under a key that names the setting', async () => {
    const fake = createFakeStripe();
    const customerMetadata = { app: 'web', tier: 'a' };
    const onCreated = createCustomerOnUserCreated({
      stripe: fake.client,
      store: createMemoryCustomerStore(),
      customerMetadata,
    });
    customerMetadata.app = 'changed later';
    await onCreated(userEvent);
    expect(fake.customerCalls[0]?.params).toEqual({
      metadata: { app: 'web', tier: 'a', firebaseUid: 'user_1' },
    });
    expect(fake.customerCalls[0]?.idempotencyKey).toMatch(
      new RegExp(`^${customerIdempotencyKey('user_1')}-m-[0-9a-f]{16}$`),
    );
  });

  it('is sent by both payment sheets when they create the customer', async () => {
    const customerMetadata = { app: 'web' };
    const oneOff = createFakePaymentSheetStripe();
    await createPaymentSheet({
      erased: false,
      store: createMemoryCustomerStore(),
      prices: { price_oneoff1: 'payment' },
      stripe: oneOff.client,
      customerMetadata,
    })({ uid: UID, priceId: 'price_oneoff1' });
    const recurring = createFakeSubscriptionSheetStripe();
    await createSubscriptionSheet({
      erased: false,
      store: createMemoryCustomerStore(),
      prices: { [PRICE]: 'subscription' },
      stripe: recurring.client,
      customerMetadata,
    })({ uid: UID, priceId: PRICE });
    for (const calls of [oneOff.customerCalls, recurring.customerCalls]) {
      expect(calls[0]?.params).toEqual({ metadata: { app: 'web', firebaseUid: UID } });
    }
  });

  it('gives the same key for the same entries in any order, and another for other entries', async () => {
    const keyOf = async (customerMetadata: Record<string, string>) => {
      const fake = createFakeStripe();
      const store = createMemoryCustomerStore();
      await ensureCustomer({ stripe: fake.client, store, customerMetadata }, 'user_1');
      return fake.customerCalls[0]?.idempotencyKey;
    };
    expect(await keyOf({ a: '1', b: '2' })).toBe(await keyOf({ b: '2', a: '1' }));
    expect(await keyOf({ a: '1' })).not.toBe(await keyOf({ a: '2' }));
    expect(await keyOf({})).toBe(customerIdempotencyKey('user_1'));
  });

  it('is sent on the customer that replaces a deleted one', async () => {
    const calls: unknown[] = [];
    const store = createMemoryCustomerStore();
    await store.putIfAbsent('user_1', 'cus_old');
    await replaceDeletedCustomer(
      {
        stripe: {
          customers: {
            create: (params) => {
              calls.push(params);
              return Promise.resolve({ id: 'cus_new' });
            },
            retrieve: () => Promise.resolve({ deleted: true }),
          },
        },
        store,
        customerMetadata: { app: 'web' },
      },
      'user_1',
      'cus_old',
    );
    expect(calls).toEqual([{ metadata: { app: 'web', firebaseUid: 'user_1' } }]);
  });

  it.each([
    ['the user id key', { firebaseUid: 'other' }],
    ['a value that is not text', { a: 1 }],
    ['an empty value', { a: '' }],
    ['a long value', { a: 'x'.repeat(501) }],
    ['a long key', { ['k'.repeat(41)]: 'x' }],
    ['a key with a bracket', { 'a[b]': 'x' }],
    [
      'too many entries',
      Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`k${String(i)}`, 'x'])),
    ],
    ['a list', ['x']],
  ])('is refused at setup: %s', (_name, customerMetadata) => {
    const fake = createFakeStripe();
    const store = createMemoryCustomerStore();
    expect(() =>
      createCustomerOnUserCreated({
        stripe: fake.client,
        store,
        customerMetadata: customerMetadata as never,
      }),
    ).toThrow('customerMetadata');
    expect(() =>
      defineCheckoutConfig({
        stripe: fake.client,
        store,
        prices: { price_one: 'payment' },
        successUrls: ['https://example.test/ok'],
        cancelUrls: ['https://example.test/no'],
        customerMetadata: customerMetadata as never,
      }),
    ).toThrow('customerMetadata');
  });
});
