import Stripe from 'stripe';
import { isMissing } from '../catalogue/stripe-client.js';
import { STRIPE_API_VERSION } from '../checkout/stripe-client.js';
import { assertStripeApiKey, withKeyMode, type KeyedStripeClient } from '../api-key.js';
import type { ErasureStripeClient } from './types.js';

/**
 * The Stripe client for the optional customer deletion. A secret or restricted key of test or live mode is accepted and sets the
 * client's `mode`; anything else throws before a client exists, and the message never contains the value. No request is made here:
 * the client only talks to Stripe when its one call is used. A customer that Stripe no longer has (`resource_missing`) counts as
 * deleted, so a repeat is harmless. Any other failure rejects.
 */
export function createErasureStripeClient(
  secretKey: unknown,
): ErasureStripeClient & KeyedStripeClient {
  assertStripeApiKey(secretKey);
  const stripe = new Stripe(secretKey, { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 2 });
  return withKeyMode(secretKey, {
    customers: {
      async del(id) {
        try {
          const done = await stripe.customers.del(id);
          return { id: done.id, deleted: done.deleted };
        } catch (error) {
          if (isMissing(error)) return { id, deleted: true };
          throw error;
        }
      },
    },
  });
}
