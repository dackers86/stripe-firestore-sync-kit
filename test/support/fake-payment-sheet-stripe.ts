import type {
  PaymentSheetIntentParams,
  PaymentSheetPrice,
  PaymentSheetStripeClient,
} from '../../src/payment-sheet/types.js';
import { createIdempotencyLedger } from './idempotency.js';

export interface FakePaymentSheetOptions {
  /** What `prices.retrieve` answers, by price id. A missing id answers null (Stripe has no such price). */
  readonly prices?: Readonly<Record<string, PaymentSheetPrice | null>>;
  readonly failCustomer?: Error;
  readonly failPrice?: Error;
  readonly failKey?: Error;
  readonly failIntent?: Error;
  /** What the fake ephemeral key answers (defaults to a test-mode key). */
  readonly key?: { readonly secret: string | undefined; readonly livemode: unknown };
  /** What the fake payment intent answers (defaults to a test-mode intent). */
  readonly intent?: {
    readonly client_secret: string | null | undefined;
    readonly livemode: unknown;
  };
}

export const PRICE_ONE_OFF: PaymentSheetPrice = {
  id: 'price_oneoff1',
  active: true,
  livemode: false,
  currency: 'eur',
  unit_amount: 1099,
  recurring: null,
};

/** A fake Stripe client built at run time. It never touches the network and never sees a key. */
export function createFakePaymentSheetStripe(options: FakePaymentSheetOptions = {}) {
  const customerCalls: { params: unknown; idempotencyKey: string }[] = [];
  const priceCalls: string[] = [];
  const keyCalls: { params: unknown; apiVersion: string }[] = [];
  const intentCalls: PaymentSheetIntentParams[] = [];
  /** The idempotency key of each payment intent call, in order. */
  const intentKeys: string[] = [];
  /** Like Stripe: a key that was used before answers the intent it made, and creates nothing new. */
  const intentsByKey = new Map<string, string>();
  const byKey = new Map<string, string>();
  const customerLedger = createIdempotencyLedger();
  const intentLedger = createIdempotencyLedger();
  let next = 1;
  const prices = options.prices ?? { price_oneoff1: PRICE_ONE_OFF };
  const client: PaymentSheetStripeClient = {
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
        return Promise.resolve({
          secret: key.secret,
          livemode: key.livemode as boolean,
        });
      },
    },
    paymentIntents: {
      create(params, requestOptions) {
        intentCalls.push(params);
        intentKeys.push(requestOptions.idempotencyKey);
        if (options.failIntent) return Promise.reject(options.failIntent);
        const refused = intentLedger.check(requestOptions.idempotencyKey, params);
        if (refused !== undefined) return Promise.reject(refused);
        let id = intentsByKey.get(requestOptions.idempotencyKey);
        if (id === undefined) {
          id = `pi_fake${String(intentsByKey.size + 1)}`;
          intentsByKey.set(requestOptions.idempotencyKey, id);
        }
        const intent = options.intent ?? {
          client_secret: 'pi_fake1_secret_fake1',
          livemode: false,
        };
        return Promise.resolve({
          id,
          client_secret: intent.client_secret ?? null,
          livemode: intent.livemode as boolean,
        });
      },
    },
  };
  return {
    client,
    customerCalls,
    priceCalls,
    keyCalls,
    intentCalls,
    intentKeys,
    /** How many different payment intents were made: calls with a key that was used before make none. */
    createdIntents: () => intentsByKey.size,
  };
}
