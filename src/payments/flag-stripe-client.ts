import Stripe from 'stripe';
import { STRIPE_API_VERSION } from '../checkout/stripe-client.js';
import { HANDLER_STRIPE_TIMEOUT_MS } from '../stripe-timeout.js';
import { assertStripeApiKey, withKeyMode, type KeyedStripeClient } from '../api-key.js';
import { createPaymentStripeClient } from './stripe-client.js';
import { createInvoiceStripeClient } from '../invoices/stripe-client.js';
import type { FlagStripeClient } from './types.js';

const idOf = (value: string | { readonly id: string } | null): string | null =>
  typeof value === 'string' ? value : (value?.id ?? null);

/**
 * The Stripe client for the refund and dispute handlers. A secret or restricted key of test or live mode is accepted and sets the
 * client's `mode`; anything else throws before a client exists, and the message never contains the value. No request is made here:
 * the client only talks to Stripe when a retrieve call is used. Only the fields the handlers read are copied out of each fetched
 * object.
 */
export function createFlagStripeClient(secretKey: unknown): FlagStripeClient & KeyedStripeClient {
  assertStripeApiKey(secretKey);
  const stripe = new Stripe(secretKey, {
    apiVersion: STRIPE_API_VERSION,
    maxNetworkRetries: 2,
    timeout: HANDLER_STRIPE_TIMEOUT_MS,
  });
  const invoiceClient = createInvoiceStripeClient(secretKey);
  const payments = createPaymentStripeClient(secretKey);
  return withKeyMode(secretKey, {
    charges: {
      async retrieve(id) {
        const charge = await stripe.charges.retrieve(id);
        return {
          id: charge.id,
          payment_intent: idOf(charge.payment_intent),
          created: charge.created,
          amount: charge.amount,
          amount_refunded: charge.amount_refunded,
          refunded: charge.refunded,
          livemode: charge.livemode,
        };
      },
    },
    refunds: {
      async retrieve(id) {
        const refund = await stripe.refunds.retrieve(id);
        return {
          id: refund.id,
          charge: idOf(refund.charge),
          payment_intent: idOf(refund.payment_intent),
          status: refund.status,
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
          created: dispute.created,
          status: dispute.status,
        };
      },
    },
    paymentIntents: payments.paymentIntents,
    ...(payments.customers === undefined ? {} : { customers: payments.customers }),
    invoices: {
      async forPayment(paymentIntentId) {
        const found = await stripe.invoicePayments.list({
          payment: { type: 'payment_intent', payment_intent: paymentIntentId },
          limit: 1,
        });
        const invoiceId = idOf(found.data[0]?.invoice ?? null);
        return invoiceId === null ? null : invoiceClient.invoices.retrieve(invoiceId);
      },
    },
  });
}
