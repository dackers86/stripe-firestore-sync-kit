import Stripe from 'stripe';
import { STRIPE_API_VERSION } from '../checkout/stripe-client.js';
import { HANDLER_STRIPE_TIMEOUT_MS } from '../stripe-timeout.js';
import { assertStripeApiKey, withKeyMode, type KeyedStripeClient } from '../api-key.js';
import type { SessionStripeClient } from './types.js';

const idOf = (value: string | { readonly id: string } | null): string | null =>
  typeof value === 'object' && value !== null ? value.id : value;

/**
 * The Stripe client for the Checkout session handlers. A secret or restricted key of test or live mode is accepted and sets the
 * client's `mode`; anything else throws before a client exists, and the message never contains the value. No request is made here:
 * the client only talks to Stripe when `checkout.sessions.retrieve` is called. Only the fields the handlers read are copied out of
 * the fetched session.
 */
export function createSessionStripeClient(
  secretKey: unknown,
): SessionStripeClient & KeyedStripeClient {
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
    checkout: {
      sessions: {
        async retrieve(id) {
          const session = await stripe.checkout.sessions.retrieve(id);
          return {
            id: session.id,
            status: session.status,
            mode: session.mode,
            livemode: session.livemode,
            created: session.created,
            expires_at: session.expires_at,
            metadata: session.metadata,
            customer: idOf(session.customer),
            subscription: idOf(session.subscription),
            payment_intent: idOf(session.payment_intent),
          };
        },
      },
    },
  });
}
