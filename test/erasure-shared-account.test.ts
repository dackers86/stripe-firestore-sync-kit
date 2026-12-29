import { describe, expect, it } from 'vitest';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createUserErasure } from '../src/erasure/erase-user.js';
import type { ErasureStripeClient } from '../src/erasure/types.js';
import { createCustomerRecordHandlers } from '../src/customers/handlers.js';
import { createFirestoreCustomerRecordStore } from '../src/customers/firestore-record-store.js';
import type { EventHandler } from '../src/webhook/handler.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';
import { createFakeErasureDb } from './support/fake-erasure-db.js';
import { createFakeBillingStripe } from './support/fake-billing-stripe.js';

const UID = 'uid-fake-001';
const APP_A = { app: 'shop-a' };
const APP_B = { app: 'shop-b' };

/** One Stripe account that two apps share: each customer names the same user id, and its metadata says which app made it. */
function sharedAccount(customers: Record<string, Record<string, string>>) {
  const fake = createFakeBillingStripe();
  const client: ErasureStripeClient = {
    ...fake.client,
    customers: {
      ...fake.client.customers,
      findByFirebaseUid: (uid) =>
        Promise.resolve(
          Object.entries(customers)
            .filter(([, metadata]) => metadata['firebaseUid'] === uid)
            .map(([id, metadata]) => ({ id, metadata })),
        ),
    },
  };
  return { fake, client };
}

const both = {
  cus_appa001: { firebaseUid: UID, ...APP_A },
  cus_appb001: { firebaseUid: UID, ...APP_B },
};

async function erase(
  client: ErasureStripeClient,
  over: Record<string, unknown> = {},
  mapped?: string,
) {
  const store = createMemoryCustomerStore();
  if (mapped !== undefined) await store.putIfAbsent(UID, mapped);
  const run = createUserErasure({
    erased: false,
    db: createFakeErasureDb(),
    store,
    stripe: client,
    ...over,
  });
  return run({ data: { uid: UID } });
}

describe('createUserErasure with customerMetadata: two apps share one Stripe account', () => {
  it("leaves the other app's customer and subscription alone, and counts it", async () => {
    const a = sharedAccount(both);
    a.fake.add('subscription', 'sub_a001', 'cus_appa001', 'active');
    a.fake.add('subscription', 'sub_b001', 'cus_appb001', 'active');
    const summary = await erase(a.client, { customerMetadata: APP_A, deleteStripeCustomer: true });
    expect(summary).toMatchObject({
      subscriptionsCanceled: 1,
      stripeCustomersDeleted: 1,
      skippedCustomers: 1,
    });
    expect(a.fake.status('sub_a001')).toBe('canceled');
    expect(a.fake.status('sub_b001')).toBe('active');
    expect([...a.fake.deleted]).toEqual(['cus_appa001']);
  });

  it('does not act on a found customer that lacks the entries (made before the setting), and counts it', async () => {
    const a = sharedAccount({ cus_old00001: { firebaseUid: UID } });
    a.fake.add('subscription', 'sub_old1', 'cus_old00001', 'active');
    const summary = await erase(a.client, { customerMetadata: APP_A });
    expect(summary).toMatchObject({ subscriptionsCanceled: 0, skippedCustomers: 1 });
    expect(a.fake.status('sub_old1')).toBe('active');
  });

  it('matches each entry exactly: another text, another case, or a missing key is not a match', async () => {
    const a = sharedAccount({
      cus_value001: { firebaseUid: UID, app: 'shop-A' },
      cus_key00001: { firebaseUid: UID, other: 'shop-a' },
      cus_extra001: { firebaseUid: UID, app: 'shop-a', region: 'eu' },
    });
    const summary = await erase(a.client, { customerMetadata: APP_A, deleteStripeCustomer: true });
    expect([...a.fake.deleted]).toEqual(['cus_extra001']);
    expect(summary).toMatchObject({ stripeCustomersDeleted: 1, skippedCustomers: 2 });
  });

  it('still trusts the customer in the mapping, also without the entries', async () => {
    const a = sharedAccount({ cus_old00001: { firebaseUid: UID } });
    a.fake.add('subscription', 'sub_old1', 'cus_old00001', 'active');
    const summary = await erase(a.client, { customerMetadata: APP_A }, 'cus_old00001');
    expect(summary).toMatchObject({
      subscriptionsCanceled: 1,
      mappingRemoved: true,
      skippedCustomers: 0,
    });
  });

  it('counts a found customer once when a subscription of the user also names it', async () => {
    const a = sharedAccount({ cus_appb001: both.cus_appb001 });
    const db = createFakeErasureDb();
    db.put('stripeSubscriptions/sub_b001', { uid: UID, customerId: 'cus_appb001' });
    const run = createUserErasure({
      erased: false,
      db,
      store: createMemoryCustomerStore(),
      stripe: a.client,
      customerMetadata: APP_A,
    });
    expect(await run({ data: { uid: UID } })).toMatchObject({ skippedCustomers: 1 });
  });

  it('keeps the search result as proof when no customerMetadata is set', async () => {
    const a = sharedAccount(both);
    const summary = await erase(a.client, { deleteStripeCustomer: true });
    expect(summary).toMatchObject({ stripeCustomersDeleted: 2, skippedCustomers: 0 });
  });

  it('proves nothing from a search answer that carries no metadata when the setting is on', async () => {
    const fake = createFakeBillingStripe();
    const client: ErasureStripeClient = {
      ...fake.client,
      customers: {
        ...fake.client.customers,
        findByFirebaseUid: () => Promise.resolve([{ id: 'cus_nometa01' }]),
      },
    };
    expect(
      await erase(client, { customerMetadata: APP_A, deleteStripeCustomer: true }),
    ).toMatchObject({
      stripeCustomersDeleted: 0,
      skippedCustomers: 1,
    });
  });

  it('refuses a setting that is not valid, before any run', () => {
    const a = sharedAccount({});
    const make = (customerMetadata: unknown) => () =>
      createUserErasure({
        erased: false,
        db: createFakeErasureDb(),
        store: createMemoryCustomerStore(),
        stripe: a.client,
        customerMetadata: customerMetadata as never,
      });
    expect(make({ firebaseUid: 'x' })).toThrow(TypeError);
    expect(make({ app: '' })).toThrow(TypeError);
    expect(make('app')).toThrow(TypeError);
  });
});

/** Both apps share the Firestore-shaped fake too, as one app's records can hold the other app's customers: the records are written by the real handlers. */
describe('createUserErasure with customerMetadata: customer records written by the handlers', () => {
  function withRecords(handlerSetting: Record<string, unknown>) {
    const a = sharedAccount(both);
    a.fake.add('subscription', 'sub_a001', 'cus_appa001', 'active');
    a.fake.add('subscription', 'sub_b001', 'cus_appb001', 'active');
    const db = createFakePaymentDb();
    const handlers = createCustomerRecordHandlers({
      erased: false,
      stripe: {
        customers: {
          retrieve: (id) =>
            Promise.resolve({
              id,
              livemode: false,
              created: 1_798_765_000,
              metadata: both[id as keyof typeof both],
            }),
        },
      },
      customers: createFirestoreCustomerRecordStore(db),
      ...handlerSetting,
    });
    const record = async (id: string) => {
      const handler = handlers['customer.created'] as EventHandler;
      await handler({
        id: `evt_${id}`,
        type: 'customer.created',
        livemode: false,
        data: { object: { id } },
      });
    };
    const retrieve = (id: string) =>
      Promise.resolve({ deleted: false, metadata: both[id as keyof typeof both] });
    const client: ErasureStripeClient = {
      ...a.client,
      customers: {
        ...a.client.customers,
        retrieve,
        findByFirebaseUid: () => Promise.resolve([]),
      },
    };
    return { a, db, record, client };
  }

  /** The erasure reads and deletes through its own fake, holding the documents that the handlers wrote. */
  const erasureDbOf = (written: ReturnType<typeof createFakePaymentDb>) => {
    const db = createFakeErasureDb();
    for (const [path, data] of written.docs) db.put(path, data);
    return db;
  };

  const erase = (w: ReturnType<typeof withRecords>) =>
    createUserErasure({
      erased: false,
      db: erasureDbOf(w.db),
      store: createMemoryCustomerStore(),
      stripe: w.client,
      customerMetadata: APP_A,
      deleteStripeCustomer: true,
    })({ data: { uid: UID } });

  it("keeps the other app's customer when an old record (made before the setting) names it, and counts it", async () => {
    const w = withRecords({});
    await w.record('cus_appa001');
    await w.record('cus_appb001');
    expect(w.db.docs.get('stripeCustomerRecords/cus_appb001')).toBeDefined();
    const summary = await erase(w);
    expect(summary).toMatchObject({
      subscriptionsCanceled: 1,
      stripeCustomersDeleted: 1,
      skippedCustomers: 1,
    });
    expect(w.a.fake.status('sub_a001')).toBe('canceled');
    expect(w.a.fake.status('sub_b001')).toBe('active');
    expect([...w.a.fake.deleted]).toEqual(['cus_appa001']);
  });

  it("writes no record for the other app's customer when the handlers have the setting, and erases as before", async () => {
    const w = withRecords({ customerMetadata: APP_A });
    await w.record('cus_appa001');
    await w.record('cus_appb001');
    expect(w.db.docs.get('stripeCustomerRecords/cus_appb001')).toBeUndefined();
    const summary = await erase(w);
    expect(summary).toMatchObject({ subscriptionsCanceled: 1, skippedCustomers: 0 });
    expect(w.a.fake.status('sub_b001')).toBe('active');
  });
});
