import { describe, expect, it, vi } from 'vitest';
import * as kit from '../src/index.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createFirestoreCustomerRecordStore } from '../src/customers/firestore-record-store.js';
import { createUserErasure } from '../src/erasure/erase-user.js';
import { createMemoryErasedStore } from '../src/erasure/erased-memory-store.js';
import type { ErasureStripeClient } from '../src/erasure/types.js';
import { createMemorySubscriptionStore } from '../src/subscriptions/memory-store.js';
import { createSubscriptionSource } from '../src/subscriptions/stripe-source.js';
import type { RetrievedSubscription } from '../src/subscriptions/stripe-source.js';
import type { SubscriptionSyncLog } from '../src/subscriptions/sync.js';
import { createMemoryUnlinkedStore } from '../src/subscriptions/unlinked-memory-store.js';
import type { WebhookEvent } from '../src/webhook/handler.js';
import { createFakeBillingStripe } from './support/fake-billing-stripe.js';
import { createFakeErasureDb } from './support/fake-erasure-db.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';

/**
 * Each setting that several parts share, against every exported handler factory and the erasure function. An entry is either a behaviour check that
 * runs the part with the setting and sees it act, or the reason the setting does not apply. A new export that is not in the table fails the first test.
 */
const SETTINGS = ['customerMetadata', 'customerMapping', 'erased', 'log'] as const;
type Setting = (typeof SETTINGS)[number];
type Entry = { readonly honours: () => Promise<void> } | { readonly notApplicable: string };

const OWN = { app: 'mine' };
const UID = 'user_1';
const DAY = 24 * 3600;
const NOW = 100 * DAY * 1000;
const event = (type: string, object: Record<string, unknown>) =>
  ({ id: 'evt_1', type, livemode: false, data: { object } }) as unknown as WebhookEvent;

type Whose = 'own' | 'other' | 'unmarked';
const metadataOf = (whose: Whose): Record<string, string> =>
  whose === 'own'
    ? { firebaseUid: UID, app: 'mine' }
    : whose === 'other'
      ? { firebaseUid: UID, app: 'other' }
      : { firebaseUid: UID };

/** A part that handles one event for a customer, built with the given options, and a count of what it wrote. */
interface Rig {
  readonly run: () => Promise<unknown>;
  readonly writes: () => number | Promise<number>;
  readonly fetchedCustomer: () => number;
}
type MakeRig = (whose: Whose, over: Record<string, unknown>) => Rig;

const writeStore = () => ({
  revision: vi.fn(() => Promise.resolve('r')),
  apply: vi.fn(() => Promise.resolve('written' as const)),
});

function customersOf(whose: Whose) {
  return {
    retrieve: vi.fn((id: string) =>
      Promise.resolve({ id, livemode: false, metadata: metadataOf(whose) }),
    ),
  };
}

const paymentRig: MakeRig = (whose, over) => {
  const payments = writeStore();
  const customers = customersOf(whose);
  const handlers = kit.createPaymentHandlers({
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
      customers,
    },
    payments,
    erased: false,
    ...over,
  } as never);
  return {
    run: () =>
      Promise.resolve(
        handlers['payment_intent.succeeded']?.(event('payment_intent.succeeded', { id: 'pi_1' })),
      ),
    writes: () => payments.apply.mock.calls.length,
    fetchedCustomer: () => customers.retrieve.mock.calls.length,
  };
};

const invoiceRig: MakeRig = (whose, over) => {
  const invoices = writeStore();
  const customers = customersOf(whose);
  const handlers = kit.createInvoiceHandlers({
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
      customers,
    },
    invoices,
    erased: false,
    ...over,
  } as never);
  return {
    run: () => Promise.resolve(handlers['invoice.paid']?.(event('invoice.paid', { id: 'in_1' }))),
    writes: () => invoices.apply.mock.calls.length,
    fetchedCustomer: () => customers.retrieve.mock.calls.length,
  };
};

const entitlementRig: MakeRig = (whose, over) => {
  const entitlements = { ...writeStore(), clearCustomer: vi.fn(() => Promise.resolve(0)) };
  const customers = customersOf(whose);
  const handlers = kit.createEntitlementHandlers({
    stripe: {
      customers,
      entitlements: {
        listActive: () => Promise.resolve({ lookupKeys: ['sso'], truncated: false }),
      },
    },
    entitlements,
    erased: false,
    ...over,
  } as never);
  const type = 'entitlements.active_entitlement_summary.updated';
  return {
    run: () => Promise.resolve(handlers[type]?.(event(type, { customer: 'cus_1' }))),
    writes: () => entitlements.apply.mock.calls.length,
    fetchedCustomer: () => customers.retrieve.mock.calls.length,
  };
};

const flagRig: MakeRig = (whose, over) => {
  const flagStore = () => ({
    revision: vi.fn(() => Promise.resolve({ refund: 'r', dispute: 'd' })),
    applyFlags: vi.fn(() => Promise.resolve('missing' as const)),
  });
  const flags = flagStore();
  const payments = writeStore();
  const customers = customersOf(whose);
  const created = NOW / 1000 - DAY;
  const handlers = kit.createFlagHandlers({
    stripe: {
      charges: {
        retrieve: () =>
          Promise.resolve({
            id: 'ch_1',
            payment_intent: 'pi_1',
            created,
            amount: 100,
            amount_refunded: 100,
            refunded: true,
            livemode: false,
          }),
      },
      disputes: { retrieve: () => Promise.reject(new Error('not used')) },
      paymentIntents: {
        retrieve: () =>
          Promise.resolve({
            id: 'pi_1',
            status: 'succeeded',
            amount: 100,
            currency: 'gbp',
            livemode: false,
            created,
            customer: 'cus_1',
            metadata: { firebaseUid: UID },
          }),
      },
      invoices: {
        forPayment: () =>
          Promise.resolve({
            id: 'in_1',
            livemode: false,
            customer: 'cus_1',
            subscription_metadata: { firebaseUid: UID },
          }),
      },
      customers,
    },
    flags,
    invoiceFlags: flagStore(),
    payments,
    erased: false,
    now: () => NOW,
    ...over,
  } as never);
  return {
    // an own payment with no document yet makes the handler wait: that is an outcome, not a skip
    run: () =>
      Promise.resolve(
        handlers['charge.refunded']?.(event('charge.refunded', { id: 'ch_1' })),
      ).catch((error: unknown) => ({ threw: (error as Error).constructor.name })),
    writes: () => payments.apply.mock.calls.length,
    fetchedCustomer: () => customers.retrieve.mock.calls.length,
  };
};

const sessionRig: MakeRig = (whose, over) => {
  const sessions = writeStore();
  const customers = customersOf(whose);
  const handlers = kit.createSessionHandlers({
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
              metadata: { firebaseUid: UID },
            }),
        },
      },
      customers,
    },
    sessions,
    erased: false,
    ...over,
  } as never);
  return {
    run: () =>
      Promise.resolve(
        handlers['checkout.session.expired']?.(event('checkout.session.expired', { id: 'cs_1' })),
      ),
    writes: () => sessions.apply.mock.calls.length,
    fetchedCustomer: () => customers.retrieve.mock.calls.length,
  };
};

const customerRecordRig: MakeRig = (whose, over) => {
  const db = createFakePaymentDb();
  const retrieve = vi.fn(() =>
    Promise.resolve({
      id: 'cus_1',
      livemode: false,
      created: 1_798_765_000,
      metadata: metadataOf(whose),
      tax_exempt: 'none',
    }),
  );
  const handlers = kit.createCustomerRecordHandlers({
    erased: false,
    stripe: {
      customers: { retrieve },
      taxIds: { list: () => Promise.resolve({ data: [], hasMore: false }) },
    },
    customers: createFirestoreCustomerRecordStore(db),
    ...over,
  } as never);
  return {
    run: () =>
      Promise.resolve(handlers['customer.created']?.(event('customer.created', { id: 'cus_1' }))),
    writes: () => db.docs.size,
    fetchedCustomer: () => retrieve.mock.calls.length,
  };
};

const subscriptionOf = (whose: Whose, withUser = true): RetrievedSubscription => ({
  id: 'sub_test_0001',
  status: 'active',
  livemode: false,
  cancel_at_period_end: false,
  metadata: withUser ? { firebaseUid: UID } : {},
  customer: { id: 'cus_1', metadata: withUser ? metadataOf(whose) : {} },
  items: { data: [{ current_period_end: 1_800_000_000, price: { id: 'price_test_1' } }] },
});

/** The subscription sync, with the entries of its log. */
function subscriptionWorld(whose: Whose, over: Record<string, unknown>) {
  const store = createMemorySubscriptionStore();
  const logs: SubscriptionSyncLog[] = [];
  const subscriptions = { retrieve: vi.fn(() => Promise.resolve(subscriptionOf(whose))) };
  const handlers = kit.createSubscriptionHandlers({
    erased: false,
    source: createSubscriptionSource({ subscriptions }),
    store,
    log: (entry: SubscriptionSyncLog) => logs.push(entry),
    ...over,
  } as never);
  const run = () =>
    Promise.resolve(
      handlers['customer.subscription.updated'](
        event('customer.subscription.updated', { id: 'sub_test_0001' }),
      ),
    );
  const stored = async () => ((await store.storedUser?.('sub_test_0001')) === undefined ? 0 : 1);
  return { run, stored, logs, fetched: () => subscriptions.retrieve.mock.calls.length };
}

const subscriptionRig: MakeRig = (whose, over) => {
  const w = subscriptionWorld(whose, over);
  return { run: w.run, writes: w.stored, fetchedCustomer: w.fetched };
};

/** The attach of unlinked subscriptions: a subscription kept without a user is stored only once its customer is linked and passes the checks. */
const unlinkedRig: MakeRig = (whose, over) => {
  const store = createMemorySubscriptionStore();
  const unlinked = createMemoryUnlinkedStore();
  let linked = false;
  const subscriptions = {
    retrieve: vi.fn(() => Promise.resolve(subscriptionOf(whose, linked))),
  };
  const options = {
    erased: false,
    source: createSubscriptionSource({ subscriptions }),
    store,
    unlinked,
    ...over,
  } as never;
  // the subscription is first kept without a user, as it would be before the customer is linked: no setting applies yet
  const sync = kit.createSubscriptionHandlers({
    ...(options as object),
    customerMetadata: undefined,
    erased: false,
    log: undefined,
  } as never);
  const attach = kit.createUnlinkedAttachHandlers(options);
  return {
    run: async () => {
      await sync['customer.subscription.updated'](
        event('customer.subscription.updated', { id: 'sub_test_0001' }),
      );
      linked = true;
      return attach['customer.updated'](event('customer.updated', { id: 'cus_1' }));
    },
    writes: async () => ((await store.storedUser?.('sub_test_0001')) === undefined ? 0 : 1),
    fetchedCustomer: () => subscriptions.retrieve.mock.calls.length,
  };
};

const notOwn = { skipped: 'not_own_customer' };

/** A part that writes a record for a user, found from the customer an event names. */
function recordPart(make: MakeRig, skippedWhenNotOwn: unknown = notOwn): Record<Setting, Entry> {
  return {
    customerMetadata: {
      honours: async () => {
        const other = make('other', { customerMetadata: OWN });
        expect(await other.run()).toEqual(skippedWhenNotOwn);
        expect(await other.writes()).toBe(0);
        expect(other.fetchedCustomer()).toBeGreaterThan(0);
        const unset = make('other', {});
        expect(await unset.run()).not.toEqual(skippedWhenNotOwn);
      },
    },
    customerMapping: {
      honours: async () => {
        const held = { get: vi.fn(() => Promise.resolve('cus_1')) };
        const settings = { customerMetadata: OWN };
        const mapped = make('unmarked', { ...settings, customerMapping: { get: held.get } });
        expect(await mapped.run()).not.toEqual(skippedWhenNotOwn);
        expect(held.get).toHaveBeenCalledWith(UID);
        const another = make('unmarked', {
          ...settings,
          customerMapping: { get: () => Promise.resolve('cus_other') },
        });
        expect(await another.run()).toEqual(skippedWhenNotOwn);
        expect(await another.writes()).toBe(0);
      },
    },
    erased: {
      honours: async () => {
        const isErased = vi.fn(() => Promise.resolve(true));
        const rig = make('own', { erased: { isErased } });
        expect(await rig.run()).toEqual({ skipped: 'user_erased' });
        expect(await rig.writes()).toBe(0);
        expect(isErased).toHaveBeenCalledWith(UID);
      },
    },
    log: {
      notApplicable:
        'the handler has no log option: a skip comes back as a fixed code, which the webhook handler records with the event',
    },
  };
}

const unlinkedEntries = (): Record<Setting, Entry> => {
  return {
    customerMetadata: {
      honours: async () => {
        const rig = unlinkedRig('other', { customerMetadata: OWN });
        await rig.run();
        expect(await rig.writes()).toBe(0);
        const own = unlinkedRig('own', { customerMetadata: OWN });
        await own.run();
        expect(await own.writes()).toBe(1);
      },
    },
    customerMapping: {
      honours: async () => {
        const mapped = unlinkedRig('unmarked', {
          customerMetadata: OWN,
          customerMapping: { get: () => Promise.resolve('cus_1') },
        });
        await mapped.run();
        expect(await mapped.writes()).toBe(1);
        const another = unlinkedRig('unmarked', {
          customerMetadata: OWN,
          customerMapping: { get: () => Promise.resolve('cus_other') },
        });
        await another.run();
        expect(await another.writes()).toBe(0);
      },
    },
    erased: {
      honours: async () => {
        const rig = unlinkedRig('own', { erased: { isErased: () => Promise.resolve(true) } });
        await rig.run();
        expect(await rig.writes()).toBe(0);
      },
    },
    log: {
      honours: async () => {
        const logs: SubscriptionSyncLog[] = [];
        // the first sync, which keeps the subscription without a user, is given no log: what is logged here comes from the attach itself
        const rig = unlinkedRig('own', { log: (entry: SubscriptionSyncLog) => logs.push(entry) });
        await rig.run();
        expect(logs).toEqual([{ code: 'written', subscriptionId: 'sub_test_0001' }]);
      },
    },
  };
};

const subscriptionEntries = (): Record<Setting, Entry> => ({
  ...recordPart(subscriptionRig, notOwn),
  log: {
    honours: async () => {
      const w = subscriptionWorld('other', { customerMetadata: OWN });
      await w.run();
      expect(w.logs).toContainEqual({ code: 'not_own_customer', subscriptionId: 'sub_test_0001' });
    },
  },
});

/** Customers found by a search on Stripe's side, each named with the user id and the entries of the app that made it. */
function erasureWorld(over: Record<string, unknown>) {
  const fake = createFakeBillingStripe();
  const client: ErasureStripeClient = {
    ...fake.client,
    customers: {
      ...fake.client.customers,
      findByFirebaseUid: () =>
        Promise.resolve([{ id: 'cus_theirs01', metadata: { firebaseUid: UID, app: 'other' } }]),
    },
  };
  const logs: string[] = [];
  const erased = createMemoryErasedStore();
  const erase = createUserErasure({
    erased,
    db: createFakeErasureDb(),
    store: createMemoryCustomerStore(),
    stripe: client,
    deleteStripeCustomer: true,
    log: (entry) => logs.push(entry.code),
    ...over,
  });
  return { fake, erase, erased, logs };
}

const erasureEntries = (): Record<Setting, Entry> => ({
  customerMetadata: {
    honours: async () => {
      const w = erasureWorld({ customerMetadata: OWN });
      expect(await w.erase({ data: { uid: UID } })).toMatchObject({
        stripeCustomersDeleted: 0,
        skippedCustomers: 1,
      });
      expect([...w.fake.deleted]).toEqual([]);
      const unset = erasureWorld({});
      expect(await unset.erase({ data: { uid: UID } })).toMatchObject({
        stripeCustomersDeleted: 1,
      });
    },
  },
  customerMapping: {
    notApplicable:
      'the mapping is its own required option, `store`: the customer it holds for the user is always acted on, and the erasure removes it last',
  },
  erased: {
    honours: async () => {
      const w = erasureWorld({});
      expect(await w.erased.isErased(UID)).toBe(false);
      await w.erase({ data: { uid: UID } });
      expect(await w.erased.isErased(UID)).toBe(true);
    },
  },
  log: {
    honours: async () => {
      const w = erasureWorld({});
      await w.erase({ data: { uid: UID } });
      expect(w.logs).toContain('erasure_done');
    },
  },
});

const catalogueEntries = (): Record<Setting, Entry> => ({
  customerMetadata: {
    notApplicable: 'the handlers read products and prices, which belong to no customer',
  },
  customerMapping: {
    notApplicable: 'the handlers read products and prices, which belong to no customer or user',
  },
  erased: {
    notApplicable: 'the catalogue holds no record of a user, so an erased user has nothing in it',
  },
  log: {
    notApplicable:
      'the handler has no log option: a skip comes back as a fixed code, which the webhook handler records with the event',
  },
});

/** Every exported handler factory, and the erasure function. */
const table: Record<string, Record<Setting, Entry>> = {
  createCatalogueHandlers: catalogueEntries(),
  createCustomerRecordHandlers: recordPart(customerRecordRig),
  createEntitlementHandlers: recordPart(entitlementRig),
  createFlagHandlers: recordPart(flagRig),
  createInvoiceHandlers: recordPart(invoiceRig),
  createPaymentHandlers: recordPart(paymentRig),
  createSessionHandlers: recordPart(sessionRig),
  createSubscriptionHandlers: subscriptionEntries(),
  createUnlinkedAttachHandlers: unlinkedEntries(),
  createUserErasure: erasureEntries(),
};

const exported = Object.keys(kit)
  .filter((name) => /^create\w*Handlers$/.test(name) || name === 'createUserErasure')
  .sort();

describe('the shared settings across the handler factories and the erasure', () => {
  it('lists every exported handler factory and the erasure function, and nothing else', () => {
    expect(Object.keys(table).sort()).toEqual(exported);
  });

  it('has an entry for every shared setting in every row', () => {
    for (const [name, row] of Object.entries(table))
      expect(Object.keys(row).sort(), name).toEqual([...SETTINGS].sort());
  });

  it.each(
    Object.entries(table).flatMap(([name, row]) => SETTINGS.map((s) => [name, s, row[s]] as const)),
  )('%s and %s', async (_name, _setting, entry) => {
    if ('notApplicable' in entry) expect(entry.notApplicable.length).toBeGreaterThan(20);
    else await entry.honours();
  });
});
