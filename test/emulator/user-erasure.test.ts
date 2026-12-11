import { beforeEach, describe, expect, it } from 'vitest';
import { createFirestoreCustomerStore } from '../../src/checkout/firestore-customer-store.js';
import { createFirestoreTrialStore } from '../../src/checkout/firestore-trial-store.js';
import { createFirestoreCustomerRecordStore } from '../../src/customers/firestore-record-store.js';
import { createFirestoreEntitlementStore } from '../../src/entitlements/firestore-entitlement-store.js';
import { createUserErasure } from '../../src/erasure/erase-user.js';
import { createFirestoreInvoiceStore } from '../../src/invoices/firestore-invoice-store.js';
import { createFirestorePaymentStore } from '../../src/payments/firestore-payment-store.js';
import { createFirestoreSessionStore } from '../../src/payments/firestore-session-store.js';
import { createFirestoreSubscriptionStore } from '../../src/subscriptions/firestore-store.js';
import { createFirestoreUnlinkedStore } from '../../src/subscriptions/unlinked-firestore-store.js';
import { emulatorDb, uniqueCollection } from './support.js';
import { createFakeBillingStripe } from '../support/fake-billing-stripe.js';
import { apply, put, upsert } from '../support/upsert.js';

const NOW = 1_700_000_000_000;

/** The kit's own stores write one user's data into one set of collections; the eraser must find all of it by the field names the stores write. */
describe('user erasure on the Firestore emulator', () => {
  const db = emulatorDb();
  // Each test gets its own collections, so no test sees another's documents.
  const fresh = () => ({
    payments: uniqueCollection('payments'),
    invoices: uniqueCollection('invoices'),
    checkoutSessions: uniqueCollection('sessions'),
    subscriptions: uniqueCollection('subscriptions'),
    unlinkedSubscriptions: uniqueCollection('unlinked'),
    entitlements: uniqueCollection('entitlements'),
    customerRecords: uniqueCollection('records'),
    trials: uniqueCollection('trials'),
  });
  let names = fresh();
  let mappings = uniqueCollection('customers');
  let store = createFirestoreCustomerStore(db, { collection: mappings });
  beforeEach(() => {
    names = fresh();
    mappings = uniqueCollection('customers');
    store = createFirestoreCustomerStore(db, { collection: mappings });
  });

  async function fill(uid: string, customerId: string, tag: string) {
    await store.putIfAbsent(uid, customerId);
    const common = { firebaseUid: uid, customerId, created: 1_700_000_000, observedAt: NOW };
    await apply(createFirestorePaymentStore(db, { collection: names.payments }), `pi_${tag}1`, {
      ...common,
      status: 'succeeded',
      amount: 1900,
      currency: 'gbp',
      failureCode: null,
    });
    await apply(createFirestoreInvoiceStore(db, { collection: names.invoices }), `in_${tag}1`, {
      ...common,
      status: 'paid',
      amountDue: 1900,
      amountPaid: 1900,
      currency: 'gbp',
      paymentActionRequired: false,
    });
    await apply(
      createFirestoreSessionStore(db, { collection: names.checkoutSessions }),
      `cs_${tag}1`,
      {
        status: 'complete',
        mode: 'payment',
        firebaseUid: uid,
        created: 1_700_000_000,
        expiresAt: 1_700_086_400,
        observedAt: NOW,
      },
    );
    await upsert(
      createFirestoreSubscriptionStore(db, { collection: names.subscriptions }),
      {
        id: `sub_${tag}1`,
        customerId,
        uid,
        status: 'active',
        priceIds: ['price_1'],
        currentPeriodEnd: 1_800_000_000,
        cancelAtPeriodEnd: false,
        created: 1_700_000_000,
        livemode: false,
      },
      NOW,
    );
    await put(createFirestoreUnlinkedStore(db, { collection: names.unlinkedSubscriptions }), {
      id: `sub_${tag}u`,
      customerId,
      status: 'active',
      priceIds: ['price_1'],
      observedAtMs: NOW,
    });
    await createFirestoreEntitlementStore(db, { collection: names.entitlements }).apply(
      uid,
      { customerId, features: ['pro'], truncated: false, observedAt: NOW },
      'absent',
    );
    await createFirestoreCustomerRecordStore(db, { collection: names.customerRecords }).apply(
      customerId,
      {
        firebaseUid: uid,
        deleted: false,
        taxExempt: 'none',
        created: 1_700_000_000,
        observedAt: NOW,
      },
      'absent',
    );
    await createFirestoreTrialStore(db, { collection: names.trials }).claim(
      uid,
      'price_1',
      'claim_test',
    );
  }

  const sizes = async () =>
    Object.fromEntries(
      await Promise.all(
        Object.entries({ ...names, mappings }).map(
          async ([key, collection]) => [key, (await db.collection(collection).get()).size] as const,
        ),
      ),
    );

  it("never touches another user's customer when the erased user's own records point at it", async () => {
    await fill('user_erase_2', 'cus_erase2', 'c');
    await fill('user_keep_2', 'cus_keep2', 'd');
    // An inconsistent record: the erased user's subscription and entitlement name the other user's customer.
    await db
      .collection(names.subscriptions)
      .doc('sub_cross_c')
      .set({ uid: 'user_erase_2', customerId: 'cus_keep2', status: 'active' });
    await db
      .collection(names.entitlements)
      .doc('user_erase_2')
      .set({ customerId: 'cus_keep2', features: ['pro'] });
    const deleted: string[] = [];
    const erase = createUserErasure({
      erased: false,
      db,
      store,
      collections: names,
      stripe: {
        customers: {
          del: (id) => {
            deleted.push(id);
            return Promise.resolve({ id, deleted: true });
          },
        },
      },
      deleteStripeCustomer: true,
      cancelSubscriptions: false,
    });
    const summary = await erase({ data: { uid: 'user_erase_2' } });
    expect(summary).toMatchObject({ skippedCustomers: 1, stripeCustomersDeleted: 1 });
    expect(deleted).toEqual(['cus_erase2']);
    expect((await db.collection(names.customerRecords).doc('cus_keep2').get()).exists).toBe(true);
    expect((await db.collection(names.unlinkedSubscriptions).doc('sub_du').get()).exists).toBe(
      true,
    );
    expect((await db.collection(names.entitlements).doc('user_keep_2').get()).exists).toBe(true);
    expect(await store.get('user_keep_2')).toBe('cus_keep2');
  }, 60_000);

  it("removes one user's records from every collection the kit writes, and no other user's, and a repeat changes nothing", async () => {
    await fill('user_erase_1', 'cus_erase1', 'a');
    await fill('user_keep_1', 'cus_keep1', 'b');
    expect(Object.values(await sizes()).every((n) => n === 2)).toBe(true);

    const billing = createFakeBillingStripe();
    billing.add('subscription', 'sub_erase1', 'cus_erase1', 'active');
    billing.add('subscription', 'sub_keep1', 'cus_keep1', 'active');
    const erase = createUserErasure({
      erased: false,
      db,
      store,
      collections: names,
      stripe: billing.client,
    });
    const summary = await erase({ data: { uid: 'user_erase_1' } });
    expect(summary).toMatchObject({
      removed: {
        payments: 1,
        invoices: 1,
        checkoutSessions: 1,
        subscriptions: 1,
        unlinkedSubscriptions: 1,
        entitlements: 1,
        customerRecords: 1,
        trials: 1,
      },
      mappingRemoved: true,
      subscriptionsCanceled: 1,
    });
    expect(billing.status('sub_erase1')).toBe('canceled');
    expect(billing.status('sub_keep1')).toBe('active');
    expect(Object.values(await sizes()).every((n) => n === 1)).toBe(true);
    expect(await store.get('user_erase_1')).toBeUndefined();
    expect(await store.get('user_keep_1')).toBe('cus_keep1');
    expect((await db.collection(names.payments).doc('pi_b1').get()).exists).toBe(true);

    const again = await erase({ data: { uid: 'user_erase_1' } });
    expect(again).toMatchObject({ mappingRemoved: false });
    expect(Object.values(await sizes()).every((n) => n === 1)).toBe(true);
  }, 60_000);
});
