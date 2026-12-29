import Stripe from 'stripe';
import { STRIPE_API_VERSION } from '../checkout/stripe-client.js';
import { HANDLER_STRIPE_TIMEOUT_MS } from '../stripe-timeout.js';
import { assertStripeApiKey, withKeyMode, type KeyedStripeClient } from '../api-key.js';
import type { PaymentStripeClient } from './types.js';

/**
 * The Stripe client for the payment handlers. A secret or restricted key of test or live mode is accepted and sets the client's
 * `mode`; anything else throws before a client exists, and the message never contains the value. No request is made here: the
 * client only talks to Stripe when one of its `retrieve` calls is made.
 */
export function createPaymentStripeClient(
  secretKey: unknown,
): PaymentStripeClient & KeyedStripeClient {
  assertStripeApiKey(secretKey);
  const stripe = new Stripe(secretKey, {
    apiVersion: STRIPE_API_VERSION,
    maxNetworkRetries: 2,
    timeout: HANDLER_STRIPE_TIMEOUT_MS,
  });
  return withKeyMode(secretKey, {
    customers: {
      async retrieve(id) {
        const customer = await stripe.customers.retrieve(id);
        if (customer.deleted === true) return { id: customer.id, deleted: true, metadata: null };
        return { id: customer.id, metadata: customer.metadata };
      },
    },
    paymentIntents: {
      // Only the fields the handlers read are copied out, so nothing else from the object travels further.
      async retrieve(id) {
        const intent = await stripe.paymentIntents.retrieve(id);
        return {
          id: intent.id,
          status: intent.status,
          amount: intent.amount,
          currency: intent.currency,
          livemode: intent.livemode,
          created: intent.created,
          customer:
            typeof intent.customer === 'string' ? intent.customer : (intent.customer?.id ?? null),
          metadata: intent.metadata,
          last_payment_error: intent.last_payment_error
            ? { code: intent.last_payment_error.code ?? null }
            : null,
        };
      },
    },
    noCostSessions: {
      async retrieve(id) {
        const session = await stripe.checkout.sessions.retrieve(id);
        const { payment_intent: intent, customer } = session;
        return {
          id: session.id,
          status: session.status,
          payment_status: session.payment_status,
          payment_intent: typeof intent === 'string' ? intent : (intent?.id ?? null),
          amount_total: session.amount_total,
          currency: session.currency,
          livemode: session.livemode,
          created: session.created,
          customer: typeof customer === 'string' ? customer : (customer?.id ?? null),
          metadata: session.metadata,
        };
      },
    },
  });
}
