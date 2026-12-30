import { HANDLER_STRIPE_TIMEOUT_MS } from '../stripe-timeout.js';
import Stripe from 'stripe';
import { STRIPE_API_VERSION } from '../checkout/stripe-client.js';
import { isMissing } from '../catalogue/stripe-client.js';
import { assertStripeApiKey, withKeyMode, type KeyedStripeClient } from '../api-key.js';
import type { PaymentSheetStripeClient } from './types.js';

/**
 * The Stripe client for the payment sheet function. A secret or restricted key of test or live mode is accepted and sets the
 * client's `mode`; anything else throws before a client exists, and the message never contains the value. No request is made here:
 * the client only talks to Stripe when one of its calls is used. Only the fields the function reads are copied out of each answer.
 */
export function createPaymentSheetStripeClient(
  secretKey: unknown,
): PaymentSheetStripeClient & KeyedStripeClient {
  assertStripeApiKey(secretKey);
  const stripe = new Stripe(secretKey, {
    apiVersion: STRIPE_API_VERSION,
    maxNetworkRetries: 2,
    timeout: HANDLER_STRIPE_TIMEOUT_MS,
  });
  return withKeyMode(secretKey, {
    customers: {
      create: (params, options) => stripe.customers.create(params, options),
      retrieve: async (id) => {
        const customer = await stripe.customers.retrieve(id);
        return customer.deleted === true
          ? { deleted: true }
          : { deleted: false, email: customer.email };
      },
      update: (id, params) => stripe.customers.update(id, { email: params.email }),
      search: async (params) => {
        const found = await stripe.customers.search(params);
        return {
          customers: found.data.map((c) => ({ id: c.id, metadata: c.metadata })),
          hasMore: found.has_more,
        };
      },
    },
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
            transform_quantity: price.transform_quantity,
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
      async retrieve(id) {
        return { status: (await stripe.paymentIntents.retrieve(id)).status };
      },
    },
  });
}
