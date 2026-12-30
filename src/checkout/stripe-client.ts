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
        const s = await stripe.subscriptions.retrieve(id, {
          expand: ['latest_invoice.payment_intent'],
        });
        const invoice = s.latest_invoice;
        const intent =
          typeof invoice === 'object' && invoice !== null
            ? (invoice as { payment_intent?: unknown }).payment_intent
            : null;
        const status =
          typeof intent === 'object' && intent !== null
            ? (intent as { status?: unknown }).status
            : null;
        return { created: s.created, paymentStatus: typeof status === 'string' ? status : null };
      },
      cancelUnpaid: async (id) => {
        const s = await stripe.subscriptions.retrieve(id, {
          expand: ['latest_invoice.payment_intent'],
        });
        const invoice = s.latest_invoice;
        const intent =
          typeof invoice === 'object' && invoice !== null
            ? (invoice as { payment_intent?: unknown }).payment_intent
            : null;
        if (s.status !== 'incomplete' || typeof intent !== 'object' || intent === null)
          throw new Error('the subscription is not waiting for a first payment');
        // Stripe refuses this once the payment has started, and then the subscription stays.
        await stripe.paymentIntents.cancel((intent as { id: string }).id);
        await stripe.subscriptions.cancel(id);
      },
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
