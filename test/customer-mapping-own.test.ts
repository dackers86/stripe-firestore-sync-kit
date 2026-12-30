import { describe, expect, it, vi } from 'vitest';
import { ensureCustomer } from '../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createCustomerRecordHandlers } from '../src/customers/handlers.js';
import { ownCustomerCheck } from '../src/customers/own-customer.js';
import { createInvoiceHandlers } from '../src/invoices/handlers.js';
import { createPaymentHandlers } from '../src/payments/handlers.js';
import { createSessionHandlers } from '../src/payments/session-handlers.js';
import { createMemorySubscriptionStore } from '../src/subscriptions/memory-store.js';
import { createSubscriptionSource } from '../src/subscriptions/stripe-source.js';
import { syncSubscription } from '../src/subscriptions/sync.js';
import type { WebhookEvent } from '../src/webhook/handler.js';

const OWN = { app: 'mine' };
const UID = 'user_1';
const event = (type: string, object: Record<string, unknown>) =>
  ({ id: 'evt_1', type, livemode: false, data: { object } }) as unknown as WebhookEvent;

/** A mapping that holds the given customers, with a spy on `get`. */
function mapping(held: Record<string, string> = {}) {
  const store = createMemoryCustomerStore();
  const ready = Promise.all(Object.entries(held).map(([u, c]) => store.putIfAbsent(u, c)));
  const get = vi.fn(async (uid: string) => {
    await ready;
    return store.get(uid);
  });
  return { get, store };
}

/** The customers an app can have on a shared account: made before the setting, by another app, or by this one. */
const made = { id: 'cus_1', livemode: false, metadata: { firebaseUid: UID } };
const other = { id: 'cus_1', livemode: false, metadata: { firebaseUid: UID, app: 'other' } };
const mine = { id: 'cus_1', livemode: false, metadata: { firebaseUid: UID, app: 'mine' } };

describe('how the customer mapping is filled', () => {
  const fake = (create: () => Promise<{ id: string }>, found: unknown[] = []) => ({
    customers: {
      create: vi.fn(create),
      retrieve: vi.fn(() => Promise.resolve({ deleted: false })),
      search: vi.fn(() => Promise.resolve({ customers: found, hasMore: false })),
    },
  });
  const conflict = Object.assign(new Error('key reused'), {
    statusCode: 400,
    type: 'StripeIdempotencyError',
  });

  it('records the customer the kit has just created, with the metadata of this deployment, and nothing else', async () => {
    const store = createMemoryCustomerStore();
    const stripe = fake(() => Promise.resolve({ id: 'cus_new' }));
    const deps = { stripe: stripe as never, store, customerMetadata: OWN };
    expect(await ensureCustomer(deps, UID)).toEqual({ customerId: 'cus_new', created: true });
    expect((stripe.customers.create.mock.calls as unknown[][])[0]?.[0]).toEqual({
      metadata: { app: 'mine', firebaseUid: UID },
    });
    expect([...(await listAll(store))]).toEqual([[UID, 'cus_new']]);
  });

  it('never replaces a customer that is already recorded', async () => {
    const store = createMemoryCustomerStore();
    await store.putIfAbsent(UID, 'cus_first');
    const stripe = fake(() => Promise.resolve({ id: 'cus_second' }));
    const deps = { stripe: stripe as never, store, customerMetadata: OWN };
    expect(await ensureCustomer(deps, UID)).toEqual({ customerId: 'cus_first', created: false });
    expect(stripe.customers.create).not.toHaveBeenCalled();
  });

  it('maps a customer found by search only when its metadata carries every entry: not another app’s customer', async () => {
    const store = createMemoryCustomerStore();
    const stripe = fake(
      () => Promise.reject(conflict),
      [{ id: 'cus_other', metadata: { firebaseUid: UID, app: 'other' } }],
    );
    const deps = { stripe: stripe as never, store, customerMetadata: OWN };
    await expect(ensureCustomer(deps, UID)).rejects.toBe(conflict);
    expect(await store.get(UID)).toBeUndefined();
    const bare = fake(
      () => Promise.reject(conflict),
      [{ id: 'cus_bare', metadata: { firebaseUid: UID } }],
    );
    await expect(ensureCustomer({ ...deps, stripe: bare as never }, UID)).rejects.toBe(conflict);
    expect(await store.get(UID)).toBeUndefined();
    const own = fake(
      () => Promise.reject(conflict),
      [{ id: 'cus_mine', metadata: { firebaseUid: UID, app: 'mine' } }],
    );
    expect(await ensureCustomer({ ...deps, stripe: own as never }, UID)).toEqual({
      customerId: 'cus_mine',
      created: false,
    });
  });

  it('does not map a customer found by search when two match or the search is not complete', async () => {
    const store = createMemoryCustomerStore();
    const two = fake(
      () => Promise.reject(conflict),
      [
        { id: 'cus_a', metadata: { firebaseUid: UID, app: 'mine' } },
        { id: 'cus_b', metadata: { firebaseUid: UID, app: 'mine' } },
      ],
    );
    await expect(
      ensureCustomer({ stripe: two as never, store, customerMetadata: OWN }, UID),
    ).rejects.toBe(conflict);
    expect(await store.get(UID)).toBeUndefined();
  });
});

async function listAll(store: ReturnType<typeof createMemoryCustomerStore>) {
  const all = new Map<string, string>();
  for await (const m of store.listMappings()) all.set(m.uid, m.customerId);
  return all;
}

describe('ownCustomerCheck with a mapping', () => {
  const check = (customer: unknown, held: Record<string, string>, setting: unknown = OWN) => {
    const map = mapping(held);
    const retrieve = vi.fn(() => Promise.resolve(customer as never));
    const isOwn = ownCustomerCheck({ customers: { retrieve } }, setting, map);
    return { isOwn: isOwn as NonNullable<typeof isOwn>, map, retrieve };
  };

  it('counts a customer the mapping holds for its user, although it lacks the entries', async () => {
    const t = check(made, { [UID]: 'cus_1' });
    expect(await t.isOwn('cus_1')).toBe(true);
  });

  it('does not count a customer the mapping does not hold, or holds another customer for the user', async () => {
    expect(await check(made, {}).isOwn('cus_1')).toBe(false);
    expect(await check(made, { [UID]: 'cus_other' }).isOwn('cus_1')).toBe(false);
    expect(await check(made, { user_2: 'cus_1' }).isOwn('cus_1')).toBe(false);
  });

  it('does not count a customer with no user id, a bad one, or no metadata', async () => {
    for (const metadata of [{}, { firebaseUid: '' }, { firebaseUid: '__reserved__' }, null]) {
      const t = check({ id: 'cus_1', metadata }, { [UID]: 'cus_1' });
      expect(await t.isOwn('cus_1')).toBe(false);
      expect(t.map.get).not.toHaveBeenCalled();
    }
  });

  it('does not count a deleted or missing customer, even when the mapping holds it', async () => {
    expect(await check({ id: 'cus_1', deleted: true }, { [UID]: 'cus_1' }).isOwn('cus_1')).toBe(
      false,
    );
    expect(await check(made, { [UID]: 'cus_1' }).isOwn(undefined)).toBe(false);
  });

  it('reads the mapping only for a customer that lacks the entries', async () => {
    const t = check(mine, {});
    expect(await t.isOwn('cus_1')).toBe(true);
    expect(t.map.get).not.toHaveBeenCalled();
  });

  it('does nothing without the setting: the mapping alone makes no customer own', () => {
    expect(ownCustomerCheck({ customers: { retrieve: vi.fn() } }, undefined, mapping())).toBe(
      undefined,
    );
  });

  it('refuses a mapping that cannot be read', () => {
    expect(() => ownCustomerCheck({ customers: { retrieve: vi.fn() } }, OWN, {})).toThrow(
      /customerMapping/,
    );
  });
});

function paymentRig(customer: unknown, held: Record<string, string> | undefined) {
  const payments = {
    revision: vi.fn(() => Promise.resolve('r')),
    apply: vi.fn(() => Promise.resolve('written' as const)),
  };
  const handlers = createPaymentHandlers({
    stripe: {
      paymentIntents: {
        retrieve: () =>
          Promise.resolve({
            id: 'pi_1',
            status: 'succeeded',
            amount: 100,
            currency: 'gbp',
            livemode: false,
            created: 1,
            customer: 'cus_1',
            metadata: { firebaseUid: UID },
          }),
      },
      customers: { retrieve: () => Promise.resolve(customer) },
    },
    payments,
    erased: false,
    customerMetadata: OWN,
    ...(held === undefined ? {} : { customerMapping: mapping(held) }),
  } as never);
  const run = () =>
    handlers['payment_intent.succeeded']?.(event('payment_intent.succeeded', { id: 'pi_1' }));
  return { run, payments };
}

function invoiceRig(customer: unknown, held: Record<string, string> | undefined) {
  const invoices = {
    revision: vi.fn(() => Promise.resolve('r')),
    apply: vi.fn(() => Promise.resolve('written' as const)),
  };
  const handlers = createInvoiceHandlers({
    stripe: {
      invoices: {
        retrieve: () =>
          Promise.resolve({
            id: 'in_1',
            status: 'open',
            amount_due: 100,
            amount_paid: 0,
            currency: 'gbp',
            livemode: false,
            created: 1,
            customer: 'cus_1',
            subscription: 'sub_1',
            subscription_metadata: { firebaseUid: UID },
          }),
      },
      customers: { retrieve: () => Promise.resolve(customer) },
    },
    invoices,
    erased: false,
    customerMetadata: OWN,
    ...(held === undefined ? {} : { customerMapping: mapping(held) }),
  } as never);
  const run = () => handlers['invoice.paid']?.(event('invoice.paid', { id: 'in_1' }));
  return { run, invoices };
}

function sessionRig(customer: unknown, held: Record<string, string> | undefined) {
  const sessions = {
    revision: vi.fn(() => Promise.resolve('r')),
    apply: vi.fn(() => Promise.resolve('written' as const)),
  };
  const trials = { releaseClaim: vi.fn(() => Promise.resolve()) };
  const handlers = createSessionHandlers({
    stripe: {
      checkout: {
        sessions: {
          retrieve: () =>
            Promise.resolve({
              id: 'cs_1',
              status: 'expired',
              mode: 'subscription',
              livemode: false,
              created: 1,
              expires_at: 2,
              customer: 'cus_1',
              metadata: { firebaseUid: UID, trialPriceId: 'price_1' },
            }),
        },
      },
      customers: { retrieve: () => Promise.resolve(customer) },
    },
    sessions,
    trials,
    erased: false,
    customerMetadata: OWN,
    ...(held === undefined ? {} : { customerMapping: mapping(held) }),
  } as never);
  const run = () =>
    handlers['checkout.session.expired']?.(event('checkout.session.expired', { id: 'cs_1' }));
  return { run, sessions, trials };
}

describe.each([
  ['payment', paymentRig, 'payments'],
  ['invoice', invoiceRig, 'invoices'],
  ['session', sessionRig, 'sessions'],
] as const)('customerMapping in the %s handlers', (_name, rig, store) => {
  const written = (r: ReturnType<typeof rig>) =>
    (
      (r as unknown as Record<string, { apply: ReturnType<typeof vi.fn> }>)[store] as {
        apply: ReturnType<typeof vi.fn>;
      }
    ).apply;

  it('off by default: a customer without the entries is skipped even when mapped', async () => {
    const r = rig(made, undefined);
    await expect(r.run()).resolves.toEqual({ skipped: 'not_own_customer' });
    expect(written(r)).not.toHaveBeenCalled();
  });

  it('on: a mapped customer without the entries is handled as own', async () => {
    const r = rig(made, { [UID]: 'cus_1' });
    await expect(r.run()).resolves.toBeUndefined();
    expect(written(r)).toHaveBeenCalledOnce();
  });

  it('on: an unmapped customer, and another app’s customer, are still skipped', async () => {
    for (const customer of [made, other]) {
      const r = rig(customer, {});
      await expect(r.run()).resolves.toEqual({ skipped: 'not_own_customer' });
      expect(written(r)).not.toHaveBeenCalled();
    }
    const elsewhere = rig(other, { [UID]: 'cus_mine_elsewhere' });
    await expect(elsewhere.run()).resolves.toEqual({ skipped: 'not_own_customer' });
  });

  it('on: a customer with the entries is still own', async () => {
    const r = rig(mine, {});
    await expect(r.run()).resolves.toBeUndefined();
  });
});

describe('customerMapping in the customer record handlers', () => {
  function records(customer: unknown, held: Record<string, string> | undefined) {
    const customers = {
      revision: vi.fn(() => Promise.resolve('r')),
      apply: vi.fn(() => Promise.resolve('written' as const)),
      markDeleted: vi.fn(() => Promise.resolve('done' as const)),
      applyTaxIds: vi.fn(() => Promise.resolve('written' as const)),
    };
    const handlers = createCustomerRecordHandlers({
      erased: false,
      stripe: {
        customers: { retrieve: () => Promise.resolve(customer) },
        taxIds: { list: () => Promise.resolve({ data: [], hasMore: false }) },
      },
      customers,
      customerMetadata: OWN,
      ...(held === undefined ? {} : { customerMapping: mapping(held) }),
    } as never);
    const send = () =>
      handlers['customer.updated']?.(event('customer.updated', { id: 'cus_1', customer: 'cus_1' }));
    return { send, customers };
  }

  it('off by default, a mapped customer without the entries is skipped', async () => {
    const r = records(made, undefined);
    await expect(r.send()).resolves.toEqual({ skipped: 'not_own_customer' });
  });

  it('on, a mapped customer is recorded; an unmapped or other app’s customer is not', async () => {
    const yes = records(made, { [UID]: 'cus_1' });
    await expect(yes.send()).resolves.toBeUndefined();
    expect(yes.customers.apply).toHaveBeenCalledOnce();
    for (const customer of [made, other]) {
      const no = records(customer, {});
      await expect(no.send()).resolves.toEqual({ skipped: 'not_own_customer' });
      expect(no.customers.apply).not.toHaveBeenCalled();
    }
  });
});

describe('customerMapping in the subscription sync', () => {
  function world(
    customerMetadata: Record<string, string>,
    held: Record<string, string> | undefined,
  ) {
    const store = createMemorySubscriptionStore();
    const source = createSubscriptionSource({
      subscriptions: {
        retrieve: () =>
          Promise.resolve({
            id: 'sub_test_0001',
            status: 'active',
            livemode: false,
            cancel_at_period_end: false,
            metadata: { firebaseUid: UID },
            customer: { id: 'cus_1', metadata: { firebaseUid: UID, ...customerMetadata } },
            items: {
              data: [{ current_period_end: 1_800_000_000, price: { id: 'price_test_1' } }],
            },
          }),
      },
    });
    const options = {
      erased: false as const,
      source,
      store,
      customerMetadata: OWN,
      ...(held === undefined ? {} : { customerMapping: mapping(held) }),
    };
    return { run: () => syncSubscription(options, 'sub_test_0001') };
  }

  it('off by default, a mapped customer without the entries is skipped', async () => {
    expect(await world({}, undefined).run()).toBe('not_own_customer');
  });

  it('on, a mapped customer is stored; an unmapped or other app’s customer is skipped', async () => {
    expect(await world({}, { [UID]: 'cus_1' }).run()).toBe('written');
    expect(await world({}, {}).run()).toBe('not_own_customer');
    expect(await world({ app: 'other' }, {}).run()).toBe('not_own_customer');
    expect(await world({ app: 'other' }, { [UID]: 'cus_elsewhere' }).run()).toBe(
      'not_own_customer',
    );
  });

  it('refuses a mapping that cannot be read', async () => {
    const source = createSubscriptionSource({ subscriptions: { retrieve: vi.fn() } });
    await expect(
      syncSubscription(
        {
          erased: false,
          source,
          store: createMemorySubscriptionStore(),
          customerMetadata: OWN,
          customerMapping: {} as never,
        },
        'sub_test_0001',
      ),
    ).rejects.toThrow(/customerMapping/);
  });
});
