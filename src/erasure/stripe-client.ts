import Stripe from 'stripe';
import { isMissing } from '../catalogue/stripe-client.js';
import { STRIPE_API_VERSION } from '../checkout/stripe-client.js';
import { assertTestModeKey } from '../test-key.js';
import type { ErasureStripeClient } from './types.js';

/**
 * The Stripe client for the optional customer deletion. A live key, a restricted key or anything that is not a test-mode secret key throws before a
 * client exists, and the message never contains the value. No request is made here: the client only talks to Stripe when its one call is used. A
 * customer that Stripe no longer has (`resource_missing`) counts as deleted, so a repeat is harmless. Any other failure rejects.
 */
export function createErasureStripeClient(secretKey: unknown): ErasureStripeClient {
  assertTestModeKey(secretKey);
  const stripe = new Stripe(secretKey, { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 2 });
  return {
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
  };
}
