import Stripe from 'stripe';
import { STRIPE_API_VERSION } from '../checkout/stripe-client.js';
import { HANDLER_STRIPE_TIMEOUT_MS } from '../stripe-timeout.js';
import { assertStripeApiKey, withKeyMode, type KeyedStripeClient } from '../api-key.js';
import type { InvoiceObject, InvoiceStripeClient } from './types.js';

/**
 * The Stripe client for the invoice handlers. A secret or restricted key of test or live mode is accepted and sets the client's
 * `mode`; anything else throws before a client exists, and the message never contains the value. No request is made here: the
 * client only talks to Stripe when `invoices.retrieve` is called. Only the fields the handlers read are copied out of the fetched
 * invoice; the subscription id and the subscription metadata snapshot come from `parent.subscription_details`.
 */
export function createInvoiceStripeClient(
  secretKey: unknown,
): InvoiceStripeClient & KeyedStripeClient {
  assertStripeApiKey(secretKey);
  const stripe = new Stripe(secretKey, {
    apiVersion: STRIPE_API_VERSION,
    maxNetworkRetries: 2,
    timeout: HANDLER_STRIPE_TIMEOUT_MS,
  });
  const flatten = (invoice: Stripe.Invoice): InvoiceObject => {
    const details = invoice.parent?.subscription_details;
    const subscription = details?.subscription;
    return {
      id: invoice.id,
      status: invoice.status,
      amount_due: invoice.amount_due,
      amount_paid: invoice.amount_paid,
      currency: invoice.currency,
      livemode: invoice.livemode,
      created: invoice.created,
      customer:
        typeof invoice.customer === 'string' ? invoice.customer : (invoice.customer?.id ?? null),
      subscription: typeof subscription === 'string' ? subscription : (subscription?.id ?? null),
      subscription_metadata: details?.metadata ?? null,
    };
  };
  return withKeyMode(secretKey, {
    customers: {
      async retrieve(id) {
        const customer = await stripe.customers.retrieve(id);
        if (customer.deleted === true) return { id: customer.id, deleted: true, metadata: null };
        return { id: customer.id, metadata: customer.metadata };
      },
    },
    invoices: {
      async retrieve(id) {
        return flatten(await stripe.invoices.retrieve(id));
      },
      async createPreview(params) {
        return flatten(await stripe.invoices.createPreview({ subscription: params.subscription }));
      },
    },
  });
}
