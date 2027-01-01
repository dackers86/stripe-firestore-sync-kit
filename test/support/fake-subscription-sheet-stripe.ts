import type {
  SubscriptionSheetCreateParams,
  SubscriptionSheetPrice,
  SubscriptionSheetStripeClient,
  SubscriptionSheetSubscription,
} from '../../src/payment-sheet/subscription-types.js';
import { createIdempotencyLedger } from './idempotency.js';

export const PRICE_RECURRING: SubscriptionSheetPrice = {
  id: 'price_recurring1',
  active: true,
  livemode: false,
  recurring: { usage_type: 'licensed' },
};

export interface FakeSubscriptionSheetOptions {
  /** What `prices.retrieve` answers, by price id. A missing id answers null (Stripe has no such price). */
  readonly prices?: Readonly<Record<string, SubscriptionSheetPrice | null>>;
  readonly failCustomer?: Error;
  readonly failPrice?: Error;
  readonly failKey?: Error;
  readonly failList?: Error;
  readonly failCreate?: Error;
  readonly failRetrieve?: Error;
  /** What the fake ephemeral key answers (defaults to a test-mode key). */
  readonly key?: { readonly secret: string | undefined; readonly livemode: unknown };
  /** Overrides what a created subscription looks like (for example no invoice secret, or live mode). */
  readonly created?: Partial<Record<keyof SubscriptionSheetSubscription, unknown>>;
}

/** A fake Stripe client built at run time. It never touches the network and never sees a key. It keeps the subscriptions it creates, per customer. */
export function createFakeSubscriptionSheetStripe(options: FakeSubscriptionSheetOptions = {}) {
  const customerCalls: { params: unknown; idempotencyKey: string }[] = [];
  const priceCalls: string[] = [];
  const keyCalls: { params: unknown; apiVersion: string }[] = [];
  const listCalls: { customer: string; price: string }[] = [];
  const retrieveCalls: string[] = [];
  const cancelCalls: string[] = [];
  /** Ids of subscriptions whose first payment has been started, which the fake never ends. */
  const started = new Set<string>();
  const createCalls: { params: SubscriptionSheetCreateParams; idempotencyKey: string }[] = [];
  /** Every subscription the fake holds, newest first, with the customer and price it belongs to. */
  const held: {
    customer: string;
    price: string;
    subscription: SubscriptionSheetSubscription;
  }[] = [];
  const byCustomerKey = new Map<string, string>();
  const customerLedger = createIdempotencyLedger();
  const subscriptionLedger = createIdempotencyLedger();
  const bySubscriptionKey = new Map<string, SubscriptionSheetSubscription>();
  let nextCustomer = 1;
  let nextSubscription = 1;
  const prices = options.prices ?? { price_recurring1: PRICE_RECURRING };
  const client: SubscriptionSheetStripeClient = {
    // no Checkout Session exists beside the sheet here: `two-surfaces.test.ts` covers both together
    checkout: {
      sessions: {
        list: () => Promise.resolve([]),
        expire: () => Promise.resolve({}),
        update: () => Promise.resolve({}),
      },
    },
    customers: {
      create(params, requestOptions) {
        customerCalls.push({ params, idempotencyKey: requestOptions.idempotencyKey });
        if (options.failCustomer) return Promise.reject(options.failCustomer);
        const refused = customerLedger.check(requestOptions.idempotencyKey, params);
        if (refused !== undefined) return Promise.reject(refused);
        let id = byCustomerKey.get(requestOptions.idempotencyKey);
        if (id === undefined) {
          id = `cus_fake${String(nextCustomer)}`;
          nextCustomer += 1;
          byCustomerKey.set(requestOptions.idempotencyKey, id);
        }
        return Promise.resolve({ id });
      },
    },
    prices: {
      retrieve(id) {
        priceCalls.push(id);
        if (options.failPrice) return Promise.reject(options.failPrice);
        return Promise.resolve(Object.hasOwn(prices, id) ? (prices[id] ?? null) : null);
      },
    },
    ephemeralKeys: {
      create(params, requestOptions) {
        keyCalls.push({ params, apiVersion: requestOptions.apiVersion });
        if (options.failKey) return Promise.reject(options.failKey);
        const key = options.key ?? { secret: 'ek_test_fakesecret1', livemode: false };
        return Promise.resolve({ secret: key.secret, livemode: key.livemode as boolean });
      },
    },
    subscriptions: {
      list(params) {
        listCalls.push(params);
        if (options.failList) return Promise.reject(options.failList);
        return Promise.resolve(
          held
            .filter((h) => h.customer === params.customer && h.price === params.price)
            .map((h) => ({ id: h.subscription.id, status: h.subscription.status })),
        );
      },
      retrieve(id) {
        retrieveCalls.push(id);
        if (options.failRetrieve) return Promise.reject(options.failRetrieve);
        const found = held.find((h) => h.subscription.id === id);
        if (found === undefined) return Promise.resolve(null);
        return Promise.resolve(found.subscription);
      },
      create(params, requestOptions) {
        createCalls.push({ params, idempotencyKey: requestOptions.idempotencyKey });
        if (options.failCreate) return Promise.reject(options.failCreate);
        const refused = subscriptionLedger.check(requestOptions.idempotencyKey, params);
        if (refused !== undefined) return Promise.reject(refused);
        const same = bySubscriptionKey.get(requestOptions.idempotencyKey);
        if (same !== undefined) return Promise.resolve({ ...same, replayed: true });
        const id = `sub_fake${String(nextSubscription)}`;
        nextSubscription += 1;
        const trial = params.trial_period_days !== undefined;
        const subscription = {
          id,
          status: trial ? 'trialing' : 'incomplete', // as Stripe answers: a trial starts trialing, with a setup intent to confirm
          livemode: false,
          customerId: params.customer,
          priceIds: params.items.map((item) => item.price),
          firebaseUid: params.metadata['firebaseUid'] ?? null,
          invoiceClientSecret: trial ? null : `pi_fake_${id}_secret_fake`,
          setupClientSecret: trial ? `seti_fake_${id}_secret_fake` : null,
          ...options.created,
        } as SubscriptionSheetSubscription;
        bySubscriptionKey.set(requestOptions.idempotencyKey, subscription);
        held.unshift({
          customer: params.customer,
          price: params.items[0]?.price ?? '',
          subscription,
        });
        return Promise.resolve(subscription);
      },
      cancelUnpaid(id) {
        cancelCalls.push(id);
        const found = held.find((h) => h.subscription.id === id);
        if (found === undefined || found.subscription.status !== 'incomplete')
          return Promise.reject(new Error('the subscription is not waiting for a first payment'));
        if (started.has(id)) return Promise.reject(new Error('the first payment has been started'));
        found.subscription = { ...found.subscription, status: 'incomplete_expired' };
        return Promise.resolve();
      },
      cancelTrial(id) {
        cancelCalls.push(id);
        const found = held.find((h) => h.subscription.id === id);
        if (found === undefined || found.subscription.status !== 'trialing' || started.has(id))
          return Promise.reject(new Error('the trial has been started'));
        found.subscription = { ...found.subscription, status: 'canceled' };
        return Promise.resolve();
      },
    },
  };
  /** Sets the status of a held subscription, as a later event in Stripe would. */
  const setStatus = (id: string, status: string): void => {
    const found = held.find((h) => h.subscription.id === id);
    if (found === undefined) throw new Error('no such subscription');
    found.subscription = { ...found.subscription, status };
  };
  /** Adds a subscription that exists in Stripe already, for a customer and price. */
  const seed = (
    customer: string,
    price: string,
    status: string,
    id = 'sub_seed1',
    secrets: 'invoice' | 'setup' | 'none' = 'invoice',
    owner: string | null = 'uid-fake-001',
  ): void => {
    held.unshift({
      customer,
      price,
      subscription: {
        id,
        status,
        livemode: false,
        customerId: customer,
        priceIds: [price],
        firebaseUid: owner,
        invoiceClientSecret: secrets === 'invoice' ? `pi_fake_${id}_secret_fake` : null,
        setupClientSecret: secrets === 'setup' ? `seti_fake_${id}_secret_fake` : null,
      },
    });
  };
  return {
    client,
    customerCalls,
    priceCalls,
    keyCalls,
    listCalls,
    retrieveCalls,
    cancelCalls,
    started,
    createCalls,
    held,
    setStatus,
    seed,
  };
}
