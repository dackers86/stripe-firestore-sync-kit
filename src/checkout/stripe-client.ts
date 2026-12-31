import { HANDLER_STRIPE_TIMEOUT_MS } from '../stripe-timeout.js';
import Stripe from 'stripe';
import { assertStripeApiKey, withKeyMode, type KeyedStripeClient } from '../api-key.js';
import type { StripeClient } from './types.js';

/**
 * The Stripe API version the kit sends with every request. It is the version that the locked `stripe` package
 * pins as its own default; a test fails when an upgrade moves that pin, so the change is made on purpose.
 */
export const STRIPE_API_VERSION = '2026-12-16.endive';

/** The most objects one list reads. A customer with more is refused rather than read in part. */
const LIST_LIMIT = 10_000;

/** Every page of a list of the library, as one array. */
export async function everyPage<T>(list: {
  autoPagingToArray(options: { limit: number }): Promise<T[]>;
}): Promise<T[]> {
  const found = await list.autoPagingToArray({ limit: LIST_LIMIT });
  if (found.length >= LIST_LIMIT) throw new Error('the list is too long to read in full');
  return found;
}

/** The calls on the existing Checkout Sessions of a customer, which Checkout and the subscription payment sheet both make. */
export function checkoutSessionCalls(
  stripe: Stripe,
): Pick<StripeClient['checkout']['sessions'], 'list' | 'expire' | 'update'> {
  return {
    list: async ({ customer, created }) =>
      (
        await everyPage(
          stripe.checkout.sessions.list({
            customer,
            limit: 100,
            ...(created === undefined ? {} : { created }),
          }),
        )
      ).map((s) => ({
        id: s.id,
        status: s.status,
        url: s.url,
        client_secret: s.client_secret,
        livemode: s.livemode,
        created: s.created,
        metadata: s.metadata,
        mode: s.mode,
        subscription:
          typeof s.subscription === 'string' ? s.subscription : (s.subscription?.id ?? null),
      })),
    expire: (id) => stripe.checkout.sessions.expire(id),
    update: (id, params) =>
      stripe.checkout.sessions.update(id, { metadata: { ...params.metadata } }),
  };
}

/**
 * The one place the kit reads a Stripe API key. A secret or restricted key of test or live mode is accepted and sets the client's
 * `mode`; anything else throws before a client exists, and the message never contains the value. No request is made here: the
 * client only talks to Stripe when one of its two calls is used.
 */
export function createStripeClient(secretKey: unknown): StripeClient & KeyedStripeClient {
  assertStripeApiKey(secretKey);
  const stripe = new Stripe(secretKey, {
    apiVersion: STRIPE_API_VERSION,
    maxNetworkRetries: 2,
    timeout: HANDLER_STRIPE_TIMEOUT_MS,
  });
  return withKeyMode(secretKey, {
    subscriptions: {
      list: async (params) =>
        (await everyPage(stripe.subscriptions.list({ ...params, status: 'all', limit: 100 }))).map(
          (s) => ({ id: s.id, status: s.status }),
        ),
      firstPayment: async (id) => {
        const read = await openPayment(stripe, id);
        return { created: read.created, paymentStatus: read.status };
      },
      cancelUnpaid: (id) => cancelUnpaidSubscription(stripe, id),
    },
    customers: {
      create: (params, options) => stripe.customers.create(params, options),
      retrieve: async (id) => {
        const customer = await stripe.customers.retrieve(id);
        return customer.deleted === true
          ? { deleted: true }
          : { deleted: false, email: customer.email };
      },
      update: (id, params) => stripe.customers.update(id, { email: params.email }),
      search: async (params) => {
        const found = await stripe.customers.search(params);
        return {
          customers: found.data.map((c) => ({ id: c.id, metadata: c.metadata })),
          hasMore: found.has_more,
        };
      },
    },
    checkout: {
      sessions: {
        create: (params, options) => {
          const { discounts, ...rest } = params;
          const sent = {
            ...rest,
            ...(discounts === undefined ? {} : { discounts: [...discounts] }),
            line_items: params.line_items.map(({ tax_rates, ...item }) => ({
              ...item,
              ...(tax_rates === undefined ? {} : { tax_rates: [...tax_rates] }),
            })),
          };
          return options === undefined
            ? stripe.checkout.sessions.create(sent)
            : stripe.checkout.sessions.create(sent, options);
        },
        ...checkoutSessionCalls(stripe),
      },
    },
  });
}

/**
 * Ends a subscription that waits for its first payment, only while nobody has started that payment. The status is read again just before: voiding the
 * first invoice of an incomplete subscription ends the subscription (`incomplete_expired`) and makes the invoice unpayable; the invoice's own payment
 * intent cannot be cancelled directly.
 */
export async function cancelUnpaidSubscription(stripe: Stripe, id: string): Promise<void> {
  const read = await openPayment(stripe, id);
  if (read.subscriptionStatus !== 'incomplete' || read.invoiceId === null || read.status === null)
    throw new Error('the subscription is not waiting for a first payment');
  if (read.status !== 'requires_payment_method')
    throw new Error('the first payment has been started');
  await stripe.invoices.voidInvoice(read.invoiceId);
}

/**
 * Reads a subscription and the payment intent of its first invoice. Stripe lists the payments of an invoice (`payments`, expanded here) and no longer
 * puts the payment intent on the invoice itself; the intent is then read by its id (only to learn its status). `status` is null when the invoice has no open payment intent.
 */
async function openPayment(
  stripe: Stripe,
  id: string,
): Promise<{
  readonly created: number;
  readonly subscriptionStatus: string;
  readonly invoiceId: string | null;
  readonly status: string | null;
}> {
  const subscription = await stripe.subscriptions.retrieve(id, {
    expand: ['latest_invoice.payments'],
  });
  const invoice = subscription.latest_invoice;
  const open =
    typeof invoice === 'object' && invoice !== null
      ? (invoice.payments?.data ?? []).filter(
          (p) => p.status === 'open' && p.payment.type === 'payment_intent',
        )
      : [];
  const only = open.length === 1 ? open[0]?.payment.payment_intent : undefined;
  const intentId = typeof only === 'string' ? only : (only?.id ?? null);
  const intent = intentId === null ? null : await stripe.paymentIntents.retrieve(intentId);
  return {
    created: subscription.created,
    subscriptionStatus: subscription.status,
    invoiceId: typeof invoice === 'object' && invoice !== null ? invoice.id : null,
    status: intent?.status ?? null,
  };
}
