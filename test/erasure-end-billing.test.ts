// A deleted user must not go on being billed: what the erasure and the user-deleted handler end at Stripe, and when they refuse to go on.
import { describe, expect, it } from 'vitest';
import { createCustomerOnUserDeleted } from '../src/auth/customer-on-user-deleted.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { endBilling } from '../src/erasure/end-billing.js';
import { ErasureIncompleteError, createUserErasure } from '../src/erasure/erase-user.js';
import { createFakeBillingStripe } from './support/fake-billing-stripe.js';
import { createFakeErasureDb } from './support/fake-erasure-db.js';

const UID = 'uid-fake-001';
const CUSTOMER = 'cus_fake1';
const SECOND = 'cus_fake2';
const LIVE = ['active', 'trialing', 'past_due', 'unpaid', 'paused', 'incomplete'];
const event = { data: { uid: UID } };

/** One customer with everything that can still bill it, and a few things that are over. */
function billed(known?: (id: string) => boolean) {
  const stripe = createFakeBillingStripe(known === undefined ? {} : { known });
  for (const status of LIVE) stripe.add('subscription', `sub_${status}`, CUSTOMER, status);
  stripe.add('subscription', 'sub_gone', CUSTOMER, 'canceled');
  stripe.add('subscription', 'sub_lapsed', CUSTOMER, 'incomplete_expired');
  stripe.add('schedule', 'sched_later', CUSTOMER, 'not_started');
  stripe.add('schedule', 'sched_running', CUSTOMER, 'active');
  for (const status of ['completed', 'released', 'canceled']) {
    stripe.add('schedule', `sched_${status}`, CUSTOMER, status);
  }
  stripe.add('session', 'cs_open', CUSTOMER, 'open');
  stripe.add('session', 'cs_done', CUSTOMER, 'complete');
  stripe.add('subscription', 'sub_other', 'cus_other', 'active');
  return stripe;
}
const live = (stripe: ReturnType<typeof createFakeBillingStripe>) =>
  stripe.objects.filter(
    (o) => o.customer !== 'cus_other' && ['open', 'not_started', ...LIVE].includes(o.status),
  );

async function setup(stripe = billed(), over: { cancelSubscriptions?: boolean } = {}) {
  const db = createFakeErasureDb();
  db.put('stripePayments/pi_1', { firebaseUid: UID });
  db.put(`stripeCustomerRecords/${CUSTOMER}`, { firebaseUid: UID });
  const store = createMemoryCustomerStore();
  await store.putIfAbsent(UID, CUSTOMER);
  const logs: string[] = [];
  const erase = createUserErasure({
    erased: false,
    db,
    store,
    stripe: stripe.client,
    log: (e) => logs.push(e.code),
    ...over,
  });
  const onDeleted = createCustomerOnUserDeleted({ store, stripe: stripe.client, ...over });
  return { db, store, stripe, erase, onDeleted, logs };
}

describe('erasing a user ends what can still bill them', () => {
  it('expires open sessions, cancels live schedules and every subscription that is not over, and only those', async () => {
    const t = await setup();
    expect(await t.erase(event)).toMatchObject({
      sessionsExpired: 1,
      schedulesCanceled: 2,
      subscriptionsCanceled: LIVE.length,
      mappingRemoved: true,
    });
    expect(live(t.stripe)).toEqual([]);
    expect(t.stripe.status('sub_other')).toBe('active');
    expect(t.stripe.status('cs_done')).toBe('complete');
    expect(t.stripe.status('sched_released')).toBe('released');
    expect(t.stripe.deleted.size).toBe(0);
    const ended = t.stripe.calls.filter((c) => /\.(?:cancel|expire) /.test(c));
    expect(ended).toHaveLength(LIVE.length + 3);
  });

  it('ends sessions, then schedules, then subscriptions, before anything is removed', async () => {
    const t = await setup();
    const order: string[] = [];
    t.stripe.hooks.before = (call) => {
      if (t.db.calls.some((c) => c.startsWith('delete'))) order.push('removed first');
      if (/\.(?:cancel|expire) /.test(call)) order.push(call.split('.')[0] ?? '');
    };
    await t.erase(event);
    expect([...new Set(order)]).toEqual(['session', 'schedule', 'subscription']);
  });

  it('is harmless a second time', async () => {
    const t = await setup();
    await t.erase(event);
    t.stripe.calls.length = 0;
    expect(await t.erase(event)).toMatchObject({ subscriptionsCanceled: 0, mappingRemoved: false });
    expect(t.stripe.calls.filter((c) => /\.(?:cancel|expire) /.test(c))).toEqual([]);
  });

  it.each([
    'customer.retrieve',
    'session.list',
    'schedule.list',
    'subscription.list',
    'session.expire',
    'schedule.cancel',
    'subscription.cancel sub_past_due',
  ])(
    'removes nothing and keeps the mapping when %s fails, and the retry finishes',
    async (fails) => {
      const t = await setup();
      const before = [...t.db.docs.keys()];
      t.stripe.failing.add(fails);
      const error = await t.erase(event).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ErasureIncompleteError);
      expect((error as ErasureIncompleteError).steps).toEqual(['cancelSubscriptions']);
      expect([...t.db.docs.keys()]).toEqual(before);
      expect(await t.store.get(UID)).toBe(CUSTOMER);
      expect(t.logs).toEqual(['erasure_incomplete']);
      t.stripe.failing.clear();
      expect(await t.erase(event)).toMatchObject({ mappingRemoved: true });
      expect(live(t.stripe)).toEqual([]);
    },
  );

  it('ends everything else when one cancellation fails', async () => {
    const t = await setup();
    t.stripe.failing.add('subscription.cancel sub_active');
    await expect(t.erase(event)).rejects.toThrow('cancelSubscriptions');
    expect(live(t.stripe).map((o) => o.id)).toEqual(['sub_active']);
  });

  it.each(['session.list', 'schedule.list'])(
    'cancels the subscriptions although %s fails, and still fails the run',
    async (fails) => {
      const t = await setup();
      t.stripe.failing.add(fails);
      await expect(t.erase(event)).rejects.toThrow('cancelSubscriptions');
      expect(t.stripe.status('sub_active')).toBe('canceled');
    },
  );

  it('fails when a list cannot be read the first time and still holds something', async () => {
    const t = await setup();
    let first = true;
    t.stripe.hooks.before = (call) => {
      if (call.startsWith('subscription.list') && first) {
        first = false;
        t.stripe.failing.add('subscription.list');
      } else t.stripe.failing.delete('subscription.list');
    };
    await expect(t.erase(event)).rejects.toThrow('cancelSubscriptions');
    expect(t.stripe.status('sub_active')).toBe('active');
  });

  it('tries every customer of the user, and fails when one of them cannot be ended', async () => {
    const t = await setup();
    t.db.put(`stripeCustomerRecords/${SECOND}`, { firebaseUid: UID });
    t.stripe.add('subscription', 'sub_second', SECOND, 'active');
    t.stripe.failing.add(`customer.retrieve ${CUSTOMER}`);
    await expect(t.erase(event)).rejects.toThrow('cancelSubscriptions');
    expect(t.stripe.status('sub_second')).toBe('canceled');
    expect(await t.store.get(UID)).toBe(CUSTOMER);
  });

  it('refuses a customer that Stripe does not know, as with the key of another mode', async () => {
    const t = await setup(billed(() => false));
    await expect(t.erase(event)).rejects.toThrow('cancelSubscriptions');
    expect(await t.store.get(UID)).toBe(CUSTOMER);
  });

  it('still cancels what a deleted customer has left, and asks for nothing that cannot be listed', async () => {
    const t = await setup();
    t.stripe.deleted.add(CUSTOMER);
    expect(await t.erase(event)).toMatchObject({
      sessionsExpired: 0,
      schedulesCanceled: 0,
      subscriptionsCanceled: LIVE.length,
      mappingRemoved: true,
    });
    for (const status of LIVE) expect(t.stripe.status(`sub_${status}`)).toBe('canceled');
    expect(t.stripe.calls.some((c) => /^(?:session|schedule)\./.test(c))).toBe(false);
  });

  it.each(['subscription.list', 'subscription.cancel sub_past_due'])(
    'fails for a deleted customer when %s fails, and keeps the mapping',
    async (fails) => {
      const t = await setup();
      t.stripe.deleted.add(CUSTOMER);
      t.stripe.failing.add(fails);
      await expect(t.erase(event)).rejects.toThrow('cancelSubscriptions');
      expect(await t.store.get(UID)).toBe(CUSTOMER);
      await expect(t.onDeleted(event)).rejects.toThrow();
      expect(await t.store.get(UID)).toBe(CUSTOMER);
    },
  );

  it('is done with a deleted customer whose subscriptions are all over', async () => {
    const t = await setup(createFakeBillingStripe());
    t.stripe.deleted.add(CUSTOMER);
    expect(await t.erase(event)).toMatchObject({ subscriptionsCanceled: 0, mappingRemoved: true });
    expect(t.stripe.calls).toEqual([
      `customer.retrieve ${CUSTOMER}`,
      `subscription.list ${CUSTOMER}`,
      `subscription.list ${CUSTOMER}`,
    ]);
  });

  it('counts a cancellation that someone else made first as done', async () => {
    const t = await setup();
    t.stripe.hooks.before = (call) => {
      const found = t.stripe.objects.find((o) => call === `subscription.cancel ${o.id}`);
      if (found?.id === 'sub_active') found.status = 'canceled';
    };
    expect(await t.erase(event)).toMatchObject({
      subscriptionsCanceled: LIVE.length - 1,
      mappingRemoved: true,
    });
  });

  it.each(['subscription', 'schedule', 'session'] as const)(
    'fails when a new %s appears while the others are ended',
    async (kind) => {
      const t = await setup();
      let added = false;
      t.stripe.hooks.before = (call) => {
        if (!added && call.startsWith('subscription.cancel')) {
          added = true;
          const status = kind === 'session' ? 'open' : 'active';
          t.stripe.add(kind, `${kind}_new`, CUSTOMER, status);
        }
      };
      await expect(t.erase(event)).rejects.toThrow('cancelSubscriptions');
      expect(await t.store.get(UID)).toBe(CUSTOMER);
    },
  );

  it('leaves Stripe as it is when it is told to', async () => {
    const t = await setup(billed(), { cancelSubscriptions: false });
    expect(await t.erase(event)).toMatchObject({ subscriptionsCanceled: 0, mappingRemoved: true });
    await t.onDeleted(event);
    expect(t.stripe.calls).toEqual([]);
  });

  /** The erasure that deletes the customer, over everything `billed` holds. */
  async function deleting(over: { cancelSubscriptions?: boolean } = {}) {
    const stripe = billed();
    const db = createFakeErasureDb();
    db.put('stripePayments/pi_1', { firebaseUid: UID });
    const store = createMemoryCustomerStore();
    await store.putIfAbsent(UID, CUSTOMER);
    const options = {
      db,
      store,
      stripe: stripe.client,
      deleteStripeCustomer: true,
      erased: false as const,
      ...over,
    };
    return { stripe, db, store, erase: createUserErasure(options) };
  }

  it('ends everything, an unpaid subscription among it, before it deletes the customer', async () => {
    const t = await deleting();
    expect(await t.erase(event)).toMatchObject({
      sessionsExpired: 1,
      schedulesCanceled: 2,
      subscriptionsCanceled: LIVE.length,
      stripeCustomersDeleted: 1,
    });
    expect(live(t.stripe)).toEqual([]);
    expect(t.stripe.status('sub_unpaid')).toBe('canceled');
    expect(t.stripe.calls.at(-1)).toBe(`customer.del ${CUSTOMER}`);
    expect(await t.erase(event)).toMatchObject({ subscriptionsCanceled: 0 });
  });

  it.each([
    'customer.retrieve',
    'session.list',
    'session.expire',
    'schedule.cancel',
    'subscription.list',
    'subscription.cancel sub_unpaid',
  ])('deletes and removes nothing when %s fails before the deletion', async (fails) => {
    const t = await deleting();
    t.stripe.failing.add(fails);
    await expect(t.erase(event)).rejects.toThrow('cancelSubscriptions');
    expect(t.stripe.deleted.size).toBe(0);
    expect(t.db.count('stripePayments')).toBe(1);
    expect(await t.store.get(UID)).toBe(CUSTOMER);
    t.stripe.failing.clear();
    expect(await t.erase(event)).toMatchObject({ stripeCustomersDeleted: 1 });
    expect(live(t.stripe)).toEqual([]);
  });

  it('only deletes when told to leave the subscriptions, and then takes a client that can only delete', async () => {
    const t = await deleting({ cancelSubscriptions: false });
    await t.erase(event);
    expect(t.stripe.calls).toEqual([`customer.del ${CUSTOMER}`]);
    const delOnly = { customers: { del: () => Promise.resolve({ deleted: true }) } };
    const options = {
      erased: false as const,
      db: createFakeErasureDb(),
      store: createMemoryCustomerStore(),
      stripe: delOnly,
      deleteStripeCustomer: true,
    };
    expect(() => createUserErasure({ ...options, cancelSubscriptions: false })).not.toThrow();
    expect(() => createUserErasure(options)).toThrow(/cancelSubscriptions/);
  });

  it('does not delete a customer that Stripe does not know, unless told to leave the subscriptions', async () => {
    const stripe = createFakeBillingStripe({ known: () => false });
    const store = createMemoryCustomerStore();
    await store.putIfAbsent(UID, CUSTOMER);
    const options = {
      erased: false as const,
      db: createFakeErasureDb(),
      store,
      stripe: stripe.client,
      deleteStripeCustomer: true,
    };
    await expect(createUserErasure(options)(event)).rejects.toThrow('cancelSubscriptions');
    expect(stripe.deleted.size).toBe(0);
    const left = createUserErasure({ ...options, cancelSubscriptions: false });
    expect(await left(event)).toMatchObject({ stripeCustomersDeleted: 1, mappingRemoved: true });
  });

  it('cannot be built without the means to cancel, so that nothing is erased without it by mistake', () => {
    const db = createFakeErasureDb();
    const store = createMemoryCustomerStore();
    const full = createFakeBillingStripe().client;
    const lacking = [
      undefined,
      { customers: { del: () => Promise.resolve({ deleted: true }) } },
      { ...full, checkout: undefined },
      { ...full, subscriptionSchedules: undefined },
      { ...full, subscriptions: { list: () => Promise.resolve([]) } },
    ];
    for (const stripe of lacking) {
      const options = { db, store, erased: false, ...(stripe === undefined ? {} : { stripe }) };
      expect(() => createUserErasure(options as never)).toThrow(/cancelSubscriptions/);
      expect(() => createCustomerOnUserDeleted(options as never)).toThrow(/cancelSubscriptions/);
    }
    for (const cancelSubscriptions of ['false', 0, null]) {
      const options = { db, store, stripe: full, erased: false, cancelSubscriptions } as never;
      expect(() => createUserErasure(options)).toThrow('true or false');
      expect(() => createCustomerOnUserDeleted(options)).toThrow('true or false');
    }
    expect(() =>
      createCustomerOnUserDeleted({
        store: { remove: () => Promise.resolve(true) } as never,
        stripe: full,
      }),
    ).toThrow('store must provide get');
  });
});

describe('the user-deleted handler ends billing before it forgets the customer', () => {
  it('cancels what is live and then removes the mapping', async () => {
    const t = await setup();
    await t.onDeleted(event);
    expect(live(t.stripe)).toEqual([]);
    expect(await t.store.get(UID)).toBeUndefined();
    await t.onDeleted(event); // a second delivery finds no mapping and asks Stripe nothing more
  });

  it('rejects and keeps the mapping when something cannot be ended, so that a retry finishes', async () => {
    const t = await setup();
    t.stripe.failing.add('subscription.cancel sub_paused');
    await expect(t.onDeleted(event)).rejects.toThrow('can still bill');
    expect(await t.store.get(UID)).toBe(CUSTOMER);
    t.stripe.failing.clear();
    await t.onDeleted(event);
    expect(await t.store.get(UID)).toBeUndefined();
  });

  it('works beside the erasure on the same event', async () => {
    const t = await setup();
    await Promise.allSettled([t.onDeleted(event), t.erase(event)]);
    await t.erase(event);
    expect(live(t.stripe)).toEqual([]);
    expect(await t.store.get(UID)).toBeUndefined();
  });
});

describe('endBilling', () => {
  it('answers how much it ended', async () => {
    const stripe = billed();
    expect(await endBilling(stripe.client, CUSTOMER)).toEqual({
      sessionsExpired: 1,
      schedulesCanceled: 2,
      subscriptionsCanceled: LIVE.length,
    });
  });
});
