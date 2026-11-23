import type { CheckoutSessionParams, StripeClient } from '../../src/checkout/types.js';

export interface FakeStripeOptions {
  /** Make `customers.create` reject with this error. */
  readonly failCustomer?: Error;
  /** Make `checkout.sessions.create` reject with this error. */
  readonly failSession?: Error;
  /** The subscriptions the fake customer holds, by status; `subscriptions.list` answers them. */
  readonly subscriptions?: readonly { readonly status: string }[];
  /** Make `subscriptions.list` reject with this error. */
  readonly failSubscriptions?: Error;
  /** What the fake session answers (defaults to a test-mode hosted page). */
  readonly session?: { readonly url: string | null; readonly livemode: boolean };
}

export interface CustomerCall {
  readonly params: { readonly metadata: Readonly<Record<string, string>> };
  readonly idempotencyKey: string;
}

/**
 * A fake Stripe client built at run time. It never touches the network and never sees a key.
 * Like the real API, `customers.create` answers the same customer for the same idempotency key.
 */
export function createFakeStripe(options: FakeStripeOptions = {}) {
  const customerCalls: CustomerCall[] = [];
  const sessionCalls: CheckoutSessionParams[] = [];
  const subscriptionCalls: { customer: string; price: string }[] = [];
  const byKey = new Map<string, string>();
  let next = 1;
  const client: StripeClient = {
    subscriptions: {
      list(params) {
        subscriptionCalls.push({ customer: params.customer, price: params.price });
        if (options.failSubscriptions) return Promise.reject(options.failSubscriptions);
        return Promise.resolve(options.subscriptions ?? []);
      },
    },
    customers: {
      create(params, requestOptions) {
        customerCalls.push({ params, idempotencyKey: requestOptions.idempotencyKey });
        if (options.failCustomer) return Promise.reject(options.failCustomer);
        let id = byKey.get(requestOptions.idempotencyKey);
        if (id === undefined) {
          id = `cus_fake${String(next)}`;
          next += 1;
          byKey.set(requestOptions.idempotencyKey, id);
        }
        return Promise.resolve({ id });
      },
    },
    checkout: {
      sessions: {
        create(params) {
          sessionCalls.push(params);
          if (options.failSession) return Promise.reject(options.failSession);
          const session = options.session ?? {
            url: 'https://checkout.stripe.com/c/pay/cs_test_fake1',
            livemode: false,
          };
          return Promise.resolve({ id: 'cs_test_fake1', ...session });
        },
      },
    },
  };
  return { client, customerCalls, sessionCalls, subscriptionCalls };
}
