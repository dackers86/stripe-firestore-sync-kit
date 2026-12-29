import { describe, expect, it } from 'vitest';
import { createCustomerRecordHandlers } from '../src/customers/handlers.js';
import { createFirestoreCustomerRecordStore } from '../src/customers/firestore-record-store.js';
import type { CustomerRecordObject, CustomerRecordsStripeClient } from '../src/customers/types.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';

const APP_A = { app: 'shop-a' };
const DOC = 'stripeCustomerRecords/cus_test_0001';

const customer = (metadata: Record<string, string>): CustomerRecordObject => ({
  id: 'cus_test_0001',
  livemode: false,
  created: 1_798_765_000,
  metadata,
  tax_exempt: 'none',
});

function setup(answer: CustomerRecordObject, over: Record<string, unknown> = {}) {
  const db = createFakePaymentDb();
  const stripe: CustomerRecordsStripeClient = {
    customers: { retrieve: () => Promise.resolve(answer) },
    taxIds: { list: () => Promise.resolve({ data: [], hasMore: false }) },
  };
  const handlers = createCustomerRecordHandlers({
    erased: false,
    stripe,
    customers: createFirestoreCustomerRecordStore(db),
    ...over,
  });
  const send = (type: string) =>
    handlers[type]?.({
      id: 'evt_test_1',
      type,
      livemode: false,
      data: { object: { id: 'cus_test_0001', customer: 'cus_test_0001' } },
    });
  return { db, send };
}

describe('customer records with customerMetadata: two apps share one Stripe account', () => {
  it("writes no record for another app's customer", async () => {
    const t = setup(customer({ firebaseUid: 'user_test_1', app: 'shop-b' }), {
      customerMetadata: APP_A,
    });
    expect(await t.send('customer.created')).toEqual({ skipped: 'not_own_customer' });
    expect(await t.send('customer.updated')).toEqual({ skipped: 'not_own_customer' });
    expect(t.db.docs.get(DOC)).toBeUndefined();
  });

  it('writes no record for a customer that lacks the entries', async () => {
    const t = setup(customer({ firebaseUid: 'user_test_1' }), { customerMetadata: APP_A });
    expect(await t.send('customer.created')).toEqual({ skipped: 'not_own_customer' });
    expect(t.db.docs.get(DOC)).toBeUndefined();
  });

  it('matches each entry exactly, so another case is not a match', async () => {
    const t = setup(customer({ firebaseUid: 'user_test_1', app: 'Shop-A' }), {
      customerMetadata: APP_A,
    });
    expect(await t.send('customer.created')).toEqual({ skipped: 'not_own_customer' });
  });

  it("records the app's own customer, also when it has more metadata", async () => {
    const t = setup(customer({ firebaseUid: 'user_test_1', app: 'shop-a', region: 'eu' }), {
      customerMetadata: APP_A,
    });
    expect(await t.send('customer.created')).toBeUndefined();
    expect(t.db.docs.get(DOC)).toMatchObject({ firebaseUid: 'user_test_1', deleted: false });
  });

  it("writes no tax ID list for another app's customer", async () => {
    const t = setup(customer({ firebaseUid: 'user_test_1', app: 'shop-b' }), {
      customerMetadata: APP_A,
    });
    expect(await t.send('customer.tax_id.created')).toEqual({ skipped: 'not_own_customer' });
  });

  it('records any customer with a user id when no setting is given, as before', async () => {
    const t = setup(customer({ firebaseUid: 'user_test_1', app: 'shop-b' }));
    expect(await t.send('customer.created')).toBeUndefined();
    expect(t.db.docs.get(DOC)).toMatchObject({ firebaseUid: 'user_test_1' });
  });

  it('refuses a setting that is not valid', () => {
    expect(() =>
      createCustomerRecordHandlers({
        erased: false,
        stripe: { customers: { retrieve: () => Promise.resolve(customer({})) } },
        customers: createFirestoreCustomerRecordStore(createFakePaymentDb()),
        customerMetadata: { firebaseUid: 'x' },
      }),
    ).toThrow(TypeError);
  });
});
