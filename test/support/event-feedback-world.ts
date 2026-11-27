// A pretend Stripe account with one user, and the handlers wired over one pretend Firestore as the guides wire them. A change made through
// `billing` sends the events Stripe sends for it to the handlers, at once and again on `redeliver`. It never touches a network.
import * as kit from '../../src/index.js';
import type { BillingStripeClient, ErasureStripeClient } from '../../src/erasure/types.js';
import { createFakeBillingStripe } from './fake-billing-stripe.js';
import { createFakePaymentDb } from './fake-payment-db.js';

export const UID = 'user_1';
const CUSTOMER = 'cus_test_1';
const metadata = { firebaseUid: UID };

function database() {
  const base = createFakePaymentDb();
  const db = {
    runTransaction: base.runTransaction.bind(base),
    collection(path: string) {
      const collection = base.collection(path);
      return {
        ...collection,
        doc: (id: string) => {
          const key = `${path}/${id}`;
          return Object.assign(collection.doc(id), {
            get: () =>
              Promise.resolve({ exists: base.docs.has(key), data: () => base.docs.get(key) }),
            delete: () => {
              base.docs.delete(key);
              return Promise.resolve();
            },
          });
        },
      };
    },
  };
  return { db, docs: base.docs };
}

export function createFeedbackWorld(erased: kit.ErasedUserStore | false) {
  const { db, docs } = database();
  const stripe = createFakeBillingStripe();
  stripe.add('subscription', 'sub_test_1', CUSTOMER, 'active');
  stripe.add('schedule', 'sub_sched_1', CUSTOMER, 'active');
  stripe.add('session', 'cs_open_1', CUSTOMER, 'open');

  const customer = () =>
    stripe.deleted.has(CUSTOMER)
      ? { id: CUSTOMER, deleted: true as const }
      : { id: CUSTOMER, livemode: false, created: 1, metadata, tax_exempt: null };
  const retrieveCustomer = () => Promise.resolve(customer());

  const handlers = kit.composeHandlers(
    kit.createSubscriptionHandlers({
      erased,
      source: {
        retrieve: (id) =>
          Promise.resolve({
            id,
            customerId: CUSTOMER,
            uid: UID,
            status: stripe.status(id) ?? 'canceled',
            priceIds: ['price_test_1'],
            currentPeriodEnd: 1_800_000_000,
            cancelAtPeriodEnd: false,
            created: 1,
            livemode: false,
          }),
      },
      // the shared fake has no transaction.create, which this store never calls
      store: kit.createFirestoreSubscriptionStore(db as never),
    }),
    kit.createInvoiceHandlers({
      erased,
      stripe: {
        invoices: {
          retrieve: (id) =>
            Promise.resolve({
              id,
              status: 'paid',
              amount_due: 1,
              amount_paid: 1,
              currency: 'gbp',
              livemode: false,
              created: 1,
              customer: CUSTOMER,
              subscription: 'sub_test_1',
              subscription_metadata: metadata,
            }),
        },
      },
      invoices: kit.createFirestoreInvoiceStore(db),
    }),
    kit.createPaymentHandlers({
      erased,
      stripe: {
        paymentIntents: {
          retrieve: (id: string) =>
            Promise.resolve({
              id,
              status: 'succeeded',
              amount: 100,
              currency: 'gbp',
              livemode: false,
              created: 1,
              customer: CUSTOMER,
              metadata,
            }),
        },
      },
      payments: kit.createFirestorePaymentStore(db),
    }),
    kit.createSessionHandlers({
      erased,
      stripe: {
        checkout: {
          sessions: {
            retrieve: (id) =>
              Promise.resolve({
                id,
                status: stripe.status(id) ?? 'expired',
                mode: 'payment',
                livemode: false,
                created: 1,
                expires_at: 2,
                metadata,
              }),
          },
        },
      },
      sessions: kit.createFirestoreSessionStore(db),
    }),
    kit.createCustomerRecordHandlers({
      erased,
      stripe: { customers: { retrieve: retrieveCustomer } },
      customers: kit.createFirestoreCustomerRecordStore(db),
    }),
    kit.createEntitlementHandlers({
      erased,
      stripe: {
        customers: { retrieve: retrieveCustomer },
        entitlements: {
          listActive: () => Promise.resolve({ lookupKeys: ['feature_a'], truncated: false }),
        },
      } as never,
      entitlements: kit.createFirestoreEntitlementStore(db),
    }),
  );

  /** The event types that were sent, handled or not. */
  const sent: string[] = [];
  const history: [string, Record<string, unknown>][] = [];
  let count = 0;
  const run = async (type: string, object: Record<string, unknown>): Promise<void> => {
    sent.push(type);
    count += 1;
    await handlers[type]?.({
      id: `evt_test_${String(count)}`,
      type,
      livemode: false,
      data: { object },
    });
  };
  const deliver = async (type: string, object: Record<string, unknown>): Promise<void> => {
    history.push([type, object]);
    await run(type, object);
  };

  const after = async <T>(done: Promise<T>, events: [string, string][]): Promise<T> => {
    const result = await done;
    for (const [type, id] of events) await deliver(type, { id, customer: CUSTOMER });
    return result;
  };
  const client = stripe.client;
  const billing: BillingStripeClient & ErasureStripeClient = {
    customers: {
      retrieve: (id) => client.customers.retrieve(id),
      del: (id) => after(client.customers.del(id), [['customer.deleted', id]]),
    },
    checkout: {
      sessions: {
        list: (input) => client.checkout.sessions.list(input),
        expire: (id) =>
          after(client.checkout.sessions.expire(id), [['checkout.session.expired', id]]),
      },
    },
    subscriptionSchedules: {
      list: (input) => client.subscriptionSchedules.list(input),
      cancel: (id) =>
        after(client.subscriptionSchedules.cancel(id), [['subscription_schedule.canceled', id]]),
    },
    subscriptions: {
      list: (input) => client.subscriptions.list(input),
      cancel: (id) =>
        after(client.subscriptions.cancel(id), [['customer.subscription.deleted', id]]),
    },
  };

  const customers = kit.createFirestoreCustomerStore(db);
  const recordsOfUser = (): string[] =>
    [...docs.entries()]
      .filter(([path, data]) => `${path} ${JSON.stringify(data)}`.includes(UID))
      .map(([path]) => path)
      .sort();

  return {
    db,
    billing,
    customers,
    handlers,
    sent,
    deliver,
    recordsOfUser,
    record: (path: string) => docs.get(path),
    /** One record of each kind, from the events that make them. */
    async seed(): Promise<void> {
      await customers.putIfAbsent(UID, CUSTOMER);
      await deliver('customer.created', { id: CUSTOMER });
      await deliver('customer.subscription.created', { id: 'sub_test_1' });
      await deliver('invoice.finalized', { id: 'in_test_1' });
      await deliver('payment_intent.succeeded', { id: 'pi_test_1' });
      await deliver('checkout.session.expired', { id: 'cs_old_1' });
      await deliver('entitlements.active_entitlement_summary.updated', { customer: CUSTOMER });
    },
    /** Sends every event so far once more. */
    async redeliver(): Promise<void> {
      for (const [type, object] of [...history]) await run(type, object);
    },
  };
}
