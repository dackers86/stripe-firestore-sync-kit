import Stripe from 'stripe';
import { STRIPE_API_VERSION } from '../checkout/stripe-client.js';
import { assertTestModeKey } from '../test-key.js';
import { createPaymentStripeClient } from './stripe-client.js';
import type { FlagStripeClient } from './types.js';

const idOf = (value: string | { readonly id: string } | null): string | null =>
  typeof value === 'string' ? value : (value?.id ?? null);

/**
 * The Stripe client for the refund and dispute handlers. A live key, a restricted key or anything that is not a test-mode secret key
 * throws before a client exists, and the message never contains the value. No request is made here: the client only talks to Stripe
 * when a retrieve call is used. Only the fields the handlers read are copied out of each fetched object.
 */
export function createFlagStripeClient(secretKey: unknown): FlagStripeClient {
  assertTestModeKey(secretKey);
  const stripe = new Stripe(secretKey, { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 2 });
  return {
    charges: {
      async retrieve(id) {
        const charge = await stripe.charges.retrieve(id);
        return {
          id: charge.id,
          payment_intent: idOf(charge.payment_intent),
          amount: charge.amount,
          amount_refunded: charge.amount_refunded,
          refunded: charge.refunded,
          livemode: charge.livemode,
        };
      },
    },
    disputes: {
      async retrieve(id) {
        const dispute = await stripe.disputes.retrieve(id);
        return {
          id: dispute.id,
          charge: idOf(dispute.charge) ?? '',
          payment_intent: idOf(dispute.payment_intent),
          livemode: dispute.livemode,
          status: dispute.status,
        };
      },
    },
    paymentIntents: createPaymentStripeClient(secretKey).paymentIntents,
  };
}
