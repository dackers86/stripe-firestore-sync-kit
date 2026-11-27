import Stripe from 'stripe';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STRIPE_API_VERSION } from '../../src/checkout/stripe-client.js';
import { createErasureStripeClient } from '../../src/erasure/stripe-client.js';
import { createUserErasure } from '../../src/erasure/erase-user.js';
import { createFakeErasureDb } from '../support/fake-erasure-db.js';
import { TAG_KEY, createCleanup, integrationKey, runTag } from './support.js';
import { ifOwned, owned, runCustomerStore, runErasureClient } from './own.js';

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
      if (!('deleted' in now))
        await stripe.customers.del(await owned(stripe.customers, customer.id));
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
    const store = runCustomerStore(() => stripe);
    const off = `user_off_${tag}`;
    const offCustomer = await makeCustomer(off);
    await store.putIfAbsent(off, offCustomer);
    db.put(`stripeCustomerRecords/${offCustomer}`, { firebaseUid: off });
    const withOption = `user_on_${tag}`;
    const onCustomer = await makeCustomer(withOption);
    await store.putIfAbsent(withOption, onCustomer);
    db.put(`stripeCustomerRecords/${onCustomer}`, { firebaseUid: withOption });

    const base = { db, store };
    const keepStripe = await createUserErasure({
      erased: false,
      ...base,
      cancelSubscriptions: false,
    })({
      data: { uid: off },
    });
    expect(keepStripe).toMatchObject({ stripeCustomersDeleted: 0, mappingRemoved: true });
    expect(await isDeleted(offCustomer)).toBe(false); // told to leave the subscriptions: Stripe is untouched

    const erase = createUserErasure({
      erased: false,
      ...base,
      stripe: runErasureClient(() => stripe, createErasureStripeClient(key)),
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
      erased: false,
      db,
      store: runCustomerStore(() => stripe),
      stripe: runErasureClient(() => stripe, createErasureStripeClient(key)),
      deleteStripeCustomer: true,
    });
    const summary = await erase({ data: { uid } });
    expect(summary).toMatchObject({ stripeCustomersDeleted: 1, mappingRemoved: false });
    expect(await isDeleted(customer)).toBe(true);
  });

  it("leaves a customer alone that a subscription claims but nothing proves is the user's", async () => {
    const db = createFakeErasureDb();
    const store = runCustomerStore(() => stripe);
    const uid = `user_mine_${tag}`;
    const mine = await makeCustomer(uid);
    await store.putIfAbsent(uid, mine);
    const other = await makeCustomer(`user_other_${tag}`);
    db.put(`stripeCustomerRecords/${other}`, { firebaseUid: `user_other_${tag}` });
    db.put('stripeSubscriptions/sub_test_x', { uid, customerId: other }); // a record that points at someone else's customer
    const erase = createUserErasure({
      erased: false,
      db,
      store,
      stripe: runErasureClient(() => stripe, createErasureStripeClient(key)),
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
    const store = runCustomerStore(() => stripe);
    const uid = `user_gone_${tag}`;
    const customer = await makeCustomer(uid);
    await store.putIfAbsent(uid, customer);
    await stripe.customers.del(await owned(stripe.customers, customer)); // deleted by someone else before the erasure runs
    const erase = createUserErasure({
      erased: false,
      db,
      store,
      stripe: runErasureClient(() => stripe, createErasureStripeClient(key)),
      deleteStripeCustomer: true,
    });
    const summary = await erase({ data: { uid } });
    expect(summary).toMatchObject({ stripeCustomersDeleted: 1, mappingRemoved: true });
    expect(await isDeleted(customer)).toBe(true);
    const again = await erase({ data: { uid } }); // a repeat finds nothing and still succeeds
    expect(again).toMatchObject({ stripeCustomersDeleted: 0, mappingRemoved: false });
  });

  it('cancels the subscriptions and schedules and expires the open session of the customer before it removes the records', async () => {
    const product = await stripe.products.create({
      name: `Kit test ${tag}`,
      metadata: { [TAG_KEY]: tag },
    });
    cleanup.add('archive product', () =>
      ifOwned(stripe.products, product.id, (one) => stripe.products.update(one, { active: false })),
    );
    const price = await stripe.prices.create({
      product: product.id,
      currency: 'gbp',
      unit_amount: 1000,
      recurring: { interval: 'month' },
      metadata: { [TAG_KEY]: tag },
    });
    cleanup.add('archive price', () =>
      ifOwned(stripe.prices, price.id, (one) => stripe.prices.update(one, { active: false })),
    );
    const uid = `user_end_${tag}`;
    const customer = await makeCustomer(uid);
    // added after the customer, so it runs before the customer is removed: a deletion leaves the status of a running schedule as it was
    cleanup.add('cancel schedules', async () => {
      if (await isDeleted(customer)) return;
      for (const s of (await stripe.subscriptionSchedules.list({ customer, limit: 100 })).data) {
        if (s.status === 'not_started' || s.status === 'active') {
          await stripe.subscriptionSchedules.cancel(
            await owned(stripe.subscriptionSchedules, s.id),
            { invoice_now: false, prorate: false },
          );
        }
      }
    });
    const card = await stripe.paymentMethods.attach('pm_card_visa', {
      customer: await owned(stripe.customers, customer),
    });
    const base = { customer, items: [{ price: price.id }], metadata: { [TAG_KEY]: tag } };
    await stripe.subscriptions.create({ ...base, default_payment_method: card.id });
    await stripe.subscriptions.create({ ...base, trial_period_days: 7 });
    await stripe.subscriptions.create({ ...base, payment_behavior: 'default_incomplete' });
    for (const start_date of ['now', Math.floor(Date.now() / 1000) + 30 * 86_400] as const) {
      await stripe.subscriptionSchedules.create({
        customer,
        start_date,
        end_behavior: 'release',
        metadata: { [TAG_KEY]: tag },
        phases: [
          {
            items: [{ price: price.id }],
            duration: { interval: 'month', interval_count: 1 },
            metadata: { [TAG_KEY]: tag },
          },
        ],
      });
    }
    await stripe.checkout.sessions.create({
      customer,
      mode: 'subscription',
      line_items: [{ price: price.id, quantity: 1 }],
      success_url: 'https://example.test/done',
      metadata: { [TAG_KEY]: tag },
    });
    const statuses = async () => ({
      subscriptions: (await stripe.subscriptions.list({ customer, status: 'all', limit: 100 })).data
        .map((s) => s.status)
        .sort(),
      schedules: (await stripe.subscriptionSchedules.list({ customer, limit: 100 })).data.map(
        (s) => s.status,
      ),
      sessions: (await stripe.checkout.sessions.list({ customer })).data.map((s) => s.status),
    });
    expect((await statuses()).subscriptions).toEqual([
      'active',
      'active',
      'incomplete',
      'trialing',
    ]);

    const db = createFakeErasureDb();
    const store = runCustomerStore(() => stripe);
    await store.putIfAbsent(uid, customer);
    db.put(`stripeCustomerRecords/${customer}`, { firebaseUid: uid });
    const erase = createUserErasure({
      erased: false,
      db,
      store,
      stripe: runErasureClient(() => stripe, createErasureStripeClient(key)),
    });
    expect(await erase({ data: { uid } })).toMatchObject({
      sessionsExpired: 1,
      schedulesCanceled: 2,
      subscriptionsCanceled: 3, // the fourth went with its running schedule
      stripeCustomersDeleted: 0,
      mappingRemoved: true,
    });
    expect(await statuses()).toEqual({
      subscriptions: ['canceled', 'canceled', 'canceled', 'incomplete_expired'],
      schedules: ['canceled', 'canceled'],
      sessions: ['expired'],
    });
    expect(await isDeleted(customer)).toBe(false);
    // Stripe switches automatic collection off on the invoices of a canceled subscription, a moment after the cancellation
    await expect
      .poll(
        async () =>
          (await stripe.invoices.list({ customer, limit: 100 })).data.filter(
            (invoice) => invoice.auto_advance === true && invoice.status !== 'paid',
          ).length,
        { timeout: 60_000, interval: 2_000 },
      )
      .toBe(0);

    await store.putIfAbsent(uid, customer); // as a retry would find it
    expect(await erase({ data: { uid } })).toMatchObject({
      sessionsExpired: 0,
      schedulesCanceled: 0,
      subscriptionsCanceled: 0,
      mappingRemoved: true,
    });
  }, 180_000);

  it('ends what is billed before a customer is deleted, and finds nothing left to cancel on it afterwards', async () => {
    const product = await stripe.products.create({
      name: `Kit test ${tag}`,
      metadata: { [TAG_KEY]: tag },
    });
    cleanup.add('archive product', () =>
      ifOwned(stripe.products, product.id, (one) => stripe.products.update(one, { active: false })),
    );
    const price = await stripe.prices.create({
      product: product.id,
      currency: 'gbp',
      unit_amount: 1000,
      recurring: { interval: 'month' },
      metadata: { [TAG_KEY]: tag },
    });
    cleanup.add('archive price', () =>
      ifOwned(stripe.prices, price.id, (one) => stripe.prices.update(one, { active: false })),
    );
    const uid = `user_del_${tag}`;
    const customer = await makeCustomer(uid);
    await stripe.subscriptions.create({
      customer,
      items: [{ price: price.id }],
      trial_period_days: 7,
      metadata: { [TAG_KEY]: tag },
    });
    const session = await stripe.checkout.sessions.create({
      customer,
      mode: 'subscription',
      line_items: [{ price: price.id, quantity: 1 }],
      success_url: 'https://example.test/done',
      metadata: { [TAG_KEY]: tag },
    });
    const db = createFakeErasureDb();
    const store = runCustomerStore(() => stripe);
    await store.putIfAbsent(uid, customer);
    const client = runErasureClient(() => stripe, createErasureStripeClient(key));
    const erase = createUserErasure({
      erased: false,
      db,
      store,
      stripe: client,
      deleteStripeCustomer: true,
    });
    expect(await erase({ data: { uid } })).toMatchObject({
      sessionsExpired: 1,
      subscriptionsCanceled: 1,
      stripeCustomersDeleted: 1,
    });
    expect((await stripe.checkout.sessions.retrieve(session.id)).status).toBe('expired');
    expect(await isDeleted(customer)).toBe(true);

    // the default erasure, finding the customer deleted, still reads its subscriptions
    await store.putIfAbsent(uid, customer);
    const again = createUserErasure({ erased: false, db, store, stripe: client });
    expect(await again({ data: { uid } })).toMatchObject({
      subscriptionsCanceled: 0,
      mappingRemoved: true,
    });
    expect((await client.subscriptions.list({ customer })).map((s) => s.status)).toEqual([
      'canceled',
    ]);
  }, 180_000);
});
