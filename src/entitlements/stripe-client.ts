import Stripe from 'stripe';
import { STRIPE_API_VERSION } from '../checkout/stripe-client.js';
import { HANDLER_STRIPE_TIMEOUT_MS } from '../stripe-timeout.js';
import { assertStripeApiKey, withKeyMode, type KeyedStripeClient } from '../api-key.js';
import type { EntitlementsStripeClient } from './types.js';

/** The most entitlements the client lists for one customer; a customer with more is reported as truncated. */
export const MAX_LISTED_ENTITLEMENTS = 200;

/**
 * The Stripe client for the entitlement handler. A secret or restricted key of test or live mode is accepted and sets the client's
 * `mode`; anything else throws before a client exists, and the message never contains the value. No request is made here: the
 * client only talks to Stripe when one of its two calls is used. Only the fields the handler reads are copied out: the customer's
 * id, mode, deleted flag and metadata, and the lookup keys of the active entitlements, listed a hundred at a time.
 */
export function createEntitlementsStripeClient(
  secretKey: unknown,
): EntitlementsStripeClient & KeyedStripeClient {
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
        if (customer.deleted === true)
          return { id: customer.id, livemode: false, deleted: true, metadata: null };
        return { id: customer.id, livemode: customer.livemode, metadata: customer.metadata };
      },
    },
    entitlements: {
      async listActive(customerId) {
        const list = stripe.entitlements.activeEntitlements.list({
          customer: customerId,
          limit: 100,
        });
        const items = await list.autoPagingToArray({ limit: MAX_LISTED_ENTITLEMENTS + 1 });
        return {
          lookupKeys: items.slice(0, MAX_LISTED_ENTITLEMENTS).map((item) => item.lookup_key),
          truncated: items.length > MAX_LISTED_ENTITLEMENTS,
        };
      },
    },
  });
}
