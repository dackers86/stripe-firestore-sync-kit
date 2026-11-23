import Stripe from 'stripe';
import { STRIPE_API_VERSION } from '../checkout/stripe-client.js';
import { isMissing } from '../catalogue/stripe-client.js';
import { assertTestModeKey } from '../test-key.js';
import type { PaymentSheetStripeClient } from './types.js';

/**
 * The Stripe client for the payment sheet function. A live key, a restricted key or anything that is not a test-mode secret key throws before a client
 * exists, and the message never contains the value. No request is made here: the client only talks to Stripe when one of its calls is used. Only the
 * fields the function reads are copied out of each answer.
 */
export function createPaymentSheetStripeClient(secretKey: unknown): PaymentSheetStripeClient {
  assertTestModeKey(secretKey);
  const stripe = new Stripe(secretKey, { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 2 });
  return {
    customers: { create: (params, options) => stripe.customers.create(params, options) },
    prices: {
      async retrieve(id) {
        try {
          const price = await stripe.prices.retrieve(id);
          return {
            id: price.id,
            active: price.active,
            livemode: price.livemode,
            currency: price.currency,
            unit_amount: price.unit_amount,
            recurring: price.recurring,
          };
        } catch (error) {
          if (isMissing(error)) return null;
          throw error;
        }
      },
    },
    ephemeralKeys: {
      async create(params, options) {
        const key = await stripe.ephemeralKeys.create(
          { customer: params.customer },
          { apiVersion: options.apiVersion },
        );
        return { secret: key.secret, livemode: key.livemode };
      },
    },
    paymentIntents: {
      async create(params, options) {
        const intent = await stripe.paymentIntents.create(
          { ...params },
          { idempotencyKey: options.idempotencyKey },
        );
        return { id: intent.id, client_secret: intent.client_secret, livemode: intent.livemode };
      },
    },
  };
}
