import { stripeKeyMode } from '../../../src/index.js';
import type { KitClients } from '../../../src/kit/wire.js';

export interface FakeObjects {
  /** The user id on the payment; give it as undefined for a payment that has none (a subscription invoice's payment). */
  readonly paymentUid?: string | undefined;
  /** The user id in the subscription metadata of invoices; give it as undefined for none. */
  readonly invoiceUid?: string | undefined;
  /** The mode of every object the fakes answer with. */
  readonly livemode?: boolean;
  /** The `created` time, in seconds, of the payment. Default 1: long ago. */
  readonly paymentCreated?: number;
}

/** Fake Stripe clients that answer fixed objects and record what was fetched. Nothing calls Stripe. */
export function createFakeClients(options: FakeObjects = {}) {
  const calls: string[] = [];
  const livemode = options.livemode ?? false;
  const user = (uid: string | undefined): Record<string, string> =>
    uid === undefined ? {} : { firebaseUid: uid };
  const paymentUid = 'paymentUid' in options ? options.paymentUid : 'user_test_1';
  const invoiceUid = 'invoiceUid' in options ? options.invoiceUid : 'user_test_1';
  const got = <Value>(call: string, value: Value): Promise<Value> => {
    calls.push(call);
    return Promise.resolve(value);
  };
  const invoice = (id: string) => ({
    id,
    status: 'paid',
    amount_due: 1900,
    amount_paid: 1900,
    currency: 'gbp',
    livemode,
    created: 1,
    customer: 'cus_test_1',
    subscription: 'sub_test_0001',
    subscription_metadata: user(invoiceUid),
  });
  const payment = (id: string) => ({
    id,
    status: 'succeeded',
    amount: 1900,
    currency: 'gbp',
    livemode,
    created: options.paymentCreated ?? 1,
    customer: 'cus_test_1',
    metadata: user(paymentUid),
  });
  const charge = (id: string) => ({
    id,
    created: options.paymentCreated ?? 1,
    payment_intent: 'pi_test_0001',
    amount: 1900,
    amount_refunded: 500,
    refunded: false,
    livemode,
  });
  const keyed = <Client extends object>(key: unknown, client: Client) => ({
    ...client,
    mode: stripeKeyMode(key),
  });
  const clients: KitClients = {
    subscriptions: (key) =>
      keyed(key, {
        retrieve: (id: string) =>
          got(`subscription ${id}`, {
            id,
            customerId: 'cus_test_1',
            uid: 'user_test_1',
            status: 'active',
            priceIds: ['price_monthly'],
            currentPeriodEnd: null,
            cancelAtPeriodEnd: false,
            livemode,
          }),
      }),
    invoices: (key) =>
      keyed(key, {
        invoices: {
          retrieve: (id: string) => got(`invoice ${id}`, invoice(id)),
          createPreview: () => got('invoice preview', invoice('in_test_next')),
        },
      }),
    payments: (key) =>
      keyed(key, {
        paymentIntents: { retrieve: (id: string) => got(`payment ${id}`, payment(id)) },
      }),
    flags: (key) =>
      keyed(key, {
        charges: { retrieve: (id: string) => got(`charge ${id}`, charge(id)) },
        refunds: {
          retrieve: (id: string) =>
            got(`refund ${id}`, {
              id,
              charge: 'ch_test_0001',
              payment_intent: 'pi_test_0001',
              status: 'succeeded',
            }),
        },
        disputes: {
          retrieve: (id: string) =>
            got(`dispute ${id}`, {
              id,
              charge: 'ch_test_0001',
              payment_intent: 'pi_test_0001',
              livemode,
              created: options.paymentCreated ?? 1,
              status: 'needs_response',
            }),
        },
        paymentIntents: { retrieve: (id: string) => got(`payment ${id}`, payment(id)) },
        invoices: { forPayment: () => got('invoice for payment', invoice('in_test_0001')) },
      }),
    entitlements: (key) =>
      keyed(key, {
        customers: {
          retrieve: (id: string) =>
            got(`customer ${id}`, { id, livemode, metadata: user('user_test_1') }),
        },
        entitlements: {
          listActive: () => got('entitlements', { lookupKeys: ['pro'], truncated: false }),
        },
      }),
  };
  return { clients, calls };
}
