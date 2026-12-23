import { HANDLER_STRIPE_TIMEOUT_MS } from '../stripe-timeout.js';
import Stripe from 'stripe';
import { STRIPE_API_VERSION } from '../checkout/stripe-client.js';
import { assertStripeApiKey, withKeyMode, type KeyedStripeClient } from '../api-key.js';
import type { PortalStripeClient } from './types.js';

/**
 * The Stripe client for the portal function. A secret or restricted key of test or live mode is accepted and sets the client's
 * `mode`; anything else throws before a client exists, and the message never contains the value. No request is made here: the
 * client only talks to Stripe when its one call is used. Only the fields the function reads are copied out: the session id, its url
 * and its mode.
 */
export function createPortalStripeClient(
  secretKey: unknown,
): PortalStripeClient & KeyedStripeClient {
  assertStripeApiKey(secretKey);
  const stripe = new Stripe(secretKey, {
    apiVersion: STRIPE_API_VERSION,
    maxNetworkRetries: 2,
    timeout: HANDLER_STRIPE_TIMEOUT_MS,
  });
  return withKeyMode(secretKey, {
    customers: {
      retrieve: async (id: string) => ({
        deleted: (await stripe.customers.retrieve(id)).deleted === true,
      }),
    },
    billingPortal: {
      sessions: {
        async create(params) {
          const session = await stripe.billingPortal.sessions.create({
            customer: params.customer,
            return_url: params.return_url,
            ...(params.configuration === undefined ? {} : { configuration: params.configuration }),
          });
          return { id: session.id, url: session.url, livemode: session.livemode };
        },
      },
    },
  });
}
