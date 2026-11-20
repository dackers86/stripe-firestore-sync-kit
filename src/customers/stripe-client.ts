import Stripe from 'stripe';
import { STRIPE_API_VERSION } from '../checkout/stripe-client.js';
import { assertTestModeKey } from '../test-key.js';
import type { CustomerRecordsStripeClient } from './types.js';

/**
 * The Stripe client for the customer record handlers. A live key, a restricted key or anything that is not a test-mode secret key throws before a
 * client exists, and the message never contains the value. No request is made until `customers.retrieve` is called. Only the fields the
 * handlers keep are copied out: email, name, phone and address are not.
 */
export function createCustomerRecordsStripeClient(secretKey: unknown): CustomerRecordsStripeClient {
  assertTestModeKey(secretKey);
  const stripe = new Stripe(secretKey, { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 2 });
  return {
    customers: {
      async retrieve(id) {
        const found = await stripe.customers.retrieve(id);
        if (found.deleted === true) return { id: found.id, deleted: true };
        return {
          id: found.id,
          livemode: found.livemode,
          created: found.created,
          metadata: found.metadata,
          tax_exempt: found.tax_exempt ?? null,
        };
      },
    },
  };
}
