import type { CheckoutSessionParams, StripeClient } from '../../src/checkout/types.js';
import { createIdempotencyLedger } from './idempotency.js';

export interface FakeStripeOptions {
  /** Make `customers.create` reject with this error. */
  readonly failCustomer?: Error;
  /** Make `checkout.sessions.create` reject with this error. */
  readonly failSession?: Error;
  /** The subscriptions the fake customer holds, by status; `subscriptions.list` answers them. */
  readonly subscriptions?: readonly {
    readonly status: string;
    readonly id?: string;
    /** The price of the subscription: `subscriptions.list` answers it only for that price. Without it, for every price. */
    readonly price?: string;
  }[];
  /** Make `checkout.sessions.list` or `checkout.sessions.expire` reject with this error. */
  readonly failList?: Error;
  readonly failExpire?: Error;
  /** The time the fake stamps its sessions with, in milliseconds. */
  readonly clock?: () => number;
  /** Called before each Stripe call answers, so that a test can order concurrent calls. */
  readonly pause?: (call: string) => Promise<void>;
  /** Make `subscriptions.list` reject with this error. */
  readonly failSubscriptions?: Error;
  /** What the fake session answers (defaults to a test-mode hosted page). */
  readonly session?: {
    readonly url: string | null;
    readonly livemode: boolean;
    readonly client_secret?: string | null;
  };
}

export interface CustomerCall {
  readonly params: { readonly metadata: Readonly<Record<string, string>> };
  readonly idempotencyKey: string;
}

/** One session as the fake holds it. */
export interface FakeSession {
  readonly id: string;
  status: 'open' | 'complete' | 'expired';
  readonly url: string | null;
  readonly client_secret?: string | null;
  readonly livemode: boolean;
  readonly created: number;
  readonly customer: string;
  readonly mode?: string;
  metadata: Readonly<Record<string, string>>;
  subscription: string | null;
}

/**
 * A fake Stripe client built at run time. It never touches the network and never sees a key.
 * Like the real API, `customers.create` and `checkout.sessions.create` answer the same object for the same idempotency key and refuse a
 * key sent with other parameters (the check is in `./idempotency.ts`). Only an open session can be expired, and a completed session starts a subscription.
 */
export function createFakeStripe(options: FakeStripeOptions = {}) {
  const customerCalls: CustomerCall[] = [];
  const sessionCalls: CheckoutSessionParams[] = [];
  const sessionKeys: string[] = [];
  const expireCalls: string[] = [];
  const updateCalls: string[] = [];
  const customerUpdates: { id: string; email: string }[] = [];
  const emails = new Map<string, string>();
  const subscriptionCalls: { customer: string; price: string }[] = [];
  const sessions: FakeSession[] = [];
  const subscriptions = (options.subscriptions ?? []).map((s, i) => ({
    id: s.id ?? `sub_held${String(i + 1)}`,
    status: s.status,
  }));
  const priceOf = new Map((options.subscriptions ?? []).map((s, i) => [i, s.price] as const));
  const byKey = new Map<string, string>();
  const bySessionKey = new Map<string, FakeSession>();
  const customerLedger = createIdempotencyLedger();
  const sessionLedger = createIdempotencyLedger();
  let next = 1;
  const pause = options.pause ?? (() => Promise.resolve());
  const answer = (session: FakeSession) => ({ ...session });
  const client: StripeClient = {
    subscriptions: {
      async list(params) {
        subscriptionCalls.push({ customer: params.customer, price: params.price });
        await pause('subscriptions.list');
        if (options.failSubscriptions) throw options.failSubscriptions;
        return subscriptions
          .filter((_, i) => priceOf.get(i) === undefined || priceOf.get(i) === params.price)
          .map((s) => ({ ...s }));
      },
    },
    customers: {
      create(params, requestOptions) {
        customerCalls.push({ params, idempotencyKey: requestOptions.idempotencyKey });
        if (options.failCustomer) return Promise.reject(options.failCustomer);
        const refused = customerLedger.check(requestOptions.idempotencyKey, params);
        if (refused !== undefined) return Promise.reject(refused);
        let id = byKey.get(requestOptions.idempotencyKey);
        if (id === undefined) {
          id = `cus_fake${String(next)}`;
          next += 1;
          byKey.set(requestOptions.idempotencyKey, id);
        }
        return Promise.resolve({ id });
      },
      retrieve: (id) => Promise.resolve({ deleted: false, email: emails.get(id) ?? null }),
      update(id, params) {
        customerUpdates.push({ id, email: params.email });
        emails.set(id, params.email);
        return Promise.resolve({});
      },
    },
    checkout: {
      sessions: {
        async create(params, requestOptions) {
          sessionCalls.push(params);
          const key = requestOptions?.idempotencyKey;
          if (key !== undefined) sessionKeys.push(key);
          await pause('sessions.create');
          if (options.failSession) throw options.failSession;
          const refused = key === undefined ? undefined : sessionLedger.check(key, params);
          if (refused !== undefined) throw refused;
          const first = key === undefined ? undefined : bySessionKey.get(key);
          if (first !== undefined) return answer(first);
          const n = String(sessions.length + 1);
          const fixed = options.session ?? {
            url: `https://checkout.stripe.com/c/pay/cs_test_fake${n}`,
            livemode: false,
          };
          const session: FakeSession = {
            id: `cs_test_fake${n}`,
            status: 'open',
            created: Math.floor((options.clock?.() ?? Date.now()) / 1000),
            customer: params.customer,
            mode: params.mode,
            metadata: { ...params.metadata },
            subscription: null,
            ...fixed,
          };
          sessions.push(session);
          if (key !== undefined) bySessionKey.set(key, session);
          return answer(session);
        },
        async list(params) {
          await pause('sessions.list');
          if (options.failList) throw options.failList;
          return sessions
            .filter((s) => s.customer === params.customer)
            .filter((s) => params.created === undefined || s.created >= params.created.gte)
            .map(answer)
            .reverse();
        },
        async expire(id) {
          expireCalls.push(id);
          await pause('sessions.expire');
          if (options.failExpire) throw options.failExpire;
          const session = sessions.find((s) => s.id === id);
          if (session?.status !== 'open') throw new Error('the session is not open');
          session.status = 'expired';
          return answer(session);
        },
        async update(id, params) {
          updateCalls.push(id);
          await pause('sessions.update');
          const session = sessions.find((s) => s.id === id);
          if (session === undefined) throw new Error('no such session');
          session.metadata = { ...session.metadata, ...params.metadata };
          return answer(session);
        },
      },
    },
  };
  /** The buyer pays an open session: it completes and starts a subscription (`incomplete` while a delayed payment is processed). */
  const pay = (id: string, status = 'active'): boolean => {
    const session = sessions.find((s) => s.id === id);
    if (session?.status !== 'open') return false;
    session.status = 'complete';
    session.subscription = `sub_paid${String(subscriptions.length + 1)}`;
    subscriptions.push({ id: session.subscription, status });
    return true;
  };
  const open = (): FakeSession[] => sessions.filter((s) => s.status === 'open');
  return {
    client,
    customerCalls,
    sessionCalls,
    sessionKeys,
    expireCalls,
    updateCalls,
    customerUpdates,
    subscriptionCalls,
    /** The subscriptions the fake customer holds: a test of both surfaces adds the payment sheet's here. */
    subscriptions,
    sessions,
    pay,
    open,
  };
}
