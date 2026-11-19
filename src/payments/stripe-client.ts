import Stripe from 'stripe';
import { STRIPE_API_VERSION } from '../checkout/stripe-client.js';
import { assertTestModeKey } from '../test-key.js';
import type { PaymentStripeClient } from './types.js';

/**
 * The Stripe client for the payment handlers. A live key, a restricted key or anything that is not a test-mode secret key throws
 * before a client exists, and the message never contains the value. No request is made here: the client only talks to Stripe when
 * `paymentIntents.retrieve` is called.
 */
export function createPaymentStripeClient(secretKey: unknown): PaymentStripeClient {
  assertTestModeKey(secretKey);
  const stripe = new Stripe(secretKey, { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 2 });
  return {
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
  };
}
