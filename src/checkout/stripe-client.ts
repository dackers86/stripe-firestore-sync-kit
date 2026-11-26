import Stripe from 'stripe';
import { assertStripeApiKey, withKeyMode, type KeyedStripeClient } from '../api-key.js';
import type { StripeClient } from './types.js';

/**
 * The Stripe API version the kit sends with every request. It is the version that the locked `stripe` package
 * pins as its own default; a test fails when an upgrade moves that pin, so the change is made on purpose.
 */
export const STRIPE_API_VERSION = '2026-11-18.endive';

/**
 * The one place the kit reads a Stripe API key. A secret or restricted key of test or live mode is accepted and sets the client's
 * `mode`; anything else throws before a client exists, and the message never contains the value. No request is made here: the
 * client only talks to Stripe when one of its two calls is used.
 */
export function createStripeClient(secretKey: unknown): StripeClient & KeyedStripeClient {
  assertStripeApiKey(secretKey);
  const stripe = new Stripe(secretKey, { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 2 });
  return withKeyMode(secretKey, {
    subscriptions: {
      list: async (params) =>
        (await stripe.subscriptions.list({ ...params, status: 'all', limit: 100 })).data.map(
          (s) => ({ status: s.status }),
        ),
    },
    customers: { create: (params, options) => stripe.customers.create(params, options) },
    checkout: {
      sessions: {
        create: (params) =>
          stripe.checkout.sessions.create({
            ...params,
            line_items: params.line_items.map(({ tax_rates, ...item }) => ({
              ...item,
              ...(tax_rates === undefined ? {} : { tax_rates: [...tax_rates] }),
            })),
          }),
      },
    },
  });
}
