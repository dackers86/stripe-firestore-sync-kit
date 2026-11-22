import Stripe from 'stripe';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STRIPE_API_VERSION } from '../../src/checkout/stripe-client.js';
import { createMemoryCustomerStore } from '../../src/checkout/memory-store.js';
import { createErasureStripeClient } from '../../src/erasure/stripe-client.js';
import { createUserErasure } from '../../src/erasure/erase-user.js';
import { createFakeErasureDb } from '../support/fake-erasure-db.js';
import { TAG_KEY, createCleanup, integrationKey, runTag } from './support.js';

const key = integrationKey();

// The optional customer deletion of the erasure function against the Stripe TEST API, through the kit's own client wrapper. Firestore is a fake (this
// file is about Stripe). The test checks what Stripe says about each customer afterwards, and that a customer it did not prove to be the user's is left alone.
describe.skipIf(key === undefined)('user erasure: Stripe test API', () => {
  const cleanup = createCleanup();
  const tag = runTag();
  let stripe: Stripe;

  /** A tagged test customer that is removed at the end of the file, whether or not the test deleted it. */
  const makeCustomer = async (uid: string): Promise<string> => {
    const customer = await stripe.customers.create({
      metadata: { [TAG_KEY]: tag, firebaseUid: uid },
    });
    cleanup.add('delete customer', async () => {
      const now = await stripe.customers.retrieve(customer.id);
      if (!('deleted' in now)) await stripe.customers.del(customer.id);
    });
    return customer.id;
  };
  const isDeleted = async (id: string): Promise<boolean> => {
    const customer = await stripe.customers.retrieve(id);
    return 'deleted' in customer; // Stripe answers a deleted customer with `deleted: true` and nothing else
  };

  beforeAll(() => {
    stripe = new Stripe(key ?? '', { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 3 });
  });

  afterAll(async () => {
    await cleanup.run();
  });

  it('deletes the mapped customer at Stripe and leaves it alone when the option is off', async () => {
    const db = createFakeErasureDb();
    const store = createMemoryCustomerStore();
    const off = `user_off_${tag}`;
    const offCustomer = await makeCustomer(off);
    await store.putIfAbsent(off, offCustomer);
    db.put(`stripeCustomerRecords/${offCustomer}`, { firebaseUid: off });
    const withOption = `user_on_${tag}`;
    const onCustomer = await makeCustomer(withOption);
    await store.putIfAbsent(withOption, onCustomer);
    db.put(`stripeCustomerRecords/${onCustomer}`, { firebaseUid: withOption });

    const base = { db, store };
    const keepStripe = await createUserErasure(base)({ data: { uid: off } });
    expect(keepStripe).toMatchObject({ stripeCustomersDeleted: 0, mappingRemoved: true });
    expect(await isDeleted(offCustomer)).toBe(false); // off by default: Stripe is untouched

    const erase = createUserErasure({
      ...base,
      stripe: createErasureStripeClient(key),
      deleteStripeCustomer: true,
    });
    const summary = await erase({ data: { uid: withOption } });
    expect(summary).toMatchObject({
      stripeCustomersDeleted: 1,
      mappingRemoved: true,
      skippedCustomers: 0,
    });
    expect(await isDeleted(onCustomer)).toBe(true);
    expect(await store.get(withOption)).toBeUndefined();
    expect(db.docs.has(`stripeCustomerRecords/${onCustomer}`)).toBe(false);
  });

  it('finds an unmapped customer through its customer record and deletes it', async () => {
    const db = createFakeErasureDb();
    const uid = `user_rec_${tag}`;
    const customer = await makeCustomer(uid);
    db.put(`stripeCustomerRecords/${customer}`, { firebaseUid: uid });
    const erase = createUserErasure({
      db,
      store: createMemoryCustomerStore(),
      stripe: createErasureStripeClient(key),
      deleteStripeCustomer: true,
    });
    const summary = await erase({ data: { uid } });
    expect(summary).toMatchObject({ stripeCustomersDeleted: 1, mappingRemoved: false });
    expect(await isDeleted(customer)).toBe(true);
  });

  it("leaves a customer alone that a subscription claims but nothing proves is the user's", async () => {
    const db = createFakeErasureDb();
    const store = createMemoryCustomerStore();
    const uid = `user_mine_${tag}`;
    const mine = await makeCustomer(uid);
    await store.putIfAbsent(uid, mine);
    const other = await makeCustomer(`user_other_${tag}`);
    db.put(`stripeCustomerRecords/${other}`, { firebaseUid: `user_other_${tag}` });
    db.put('stripeSubscriptions/sub_test_x', { uid, customerId: other }); // a record that points at someone else's customer
    const erase = createUserErasure({
      db,
      store,
      stripe: createErasureStripeClient(key),
      deleteStripeCustomer: true,
    });
    const summary = await erase({ data: { uid } });
    expect(summary).toMatchObject({ stripeCustomersDeleted: 1, skippedCustomers: 1 });
    expect(await isDeleted(mine)).toBe(true);
    expect(await isDeleted(other)).toBe(false);
    expect(db.docs.has(`stripeCustomerRecords/${other}`)).toBe(true);
  });

  it('treats a customer that Stripe no longer has as deleted, so a retry succeeds', async () => {
    const db = createFakeErasureDb();
    const store = createMemoryCustomerStore();
    const uid = `user_gone_${tag}`;
    const customer = await makeCustomer(uid);
    await store.putIfAbsent(uid, customer);
    await stripe.customers.del(customer); // deleted by someone else before the erasure runs
    const erase = createUserErasure({
      db,
      store,
      stripe: createErasureStripeClient(key),
      deleteStripeCustomer: true,
    });
    const summary = await erase({ data: { uid } });
    expect(summary).toMatchObject({ stripeCustomersDeleted: 1, mappingRemoved: true });
    expect(await isDeleted(customer)).toBe(true);
    const again = await erase({ data: { uid } }); // a repeat finds nothing and still succeeds
    expect(again).toMatchObject({ stripeCustomersDeleted: 0, mappingRemoved: false });
  });
});
