import { HANDLER_STRIPE_TIMEOUT_MS } from '../stripe-timeout.js';
import Stripe from 'stripe';
import { isMissing } from '../catalogue/stripe-client.js';
import {
  STRIPE_API_VERSION,
  cancelUnpaidSubscription,
  checkoutSessionCalls,
  everyPage,
} from '../checkout/stripe-client.js';
import { assertStripeApiKey, withKeyMode, type KeyedStripeClient } from '../api-key.js';
import type {
  SubscriptionSheetStripeClient,
  SubscriptionSheetSubscription,
} from './subscription-types.js';

/** The setup intent statuses in which the user still has something to do. */
const WAITING = new Set(['requires_payment_method', 'requires_confirmation', 'requires_action']);

/** What is expanded on a subscription so that the two client secrets can be read from one answer. */
const EXPAND = ['latest_invoice.confirmation_secret', 'pending_setup_intent'];

function copyOut(subscription: Stripe.Subscription): SubscriptionSheetSubscription {
  const invoice = subscription.latest_invoice;
  const setup = subscription.pending_setup_intent;
  return {
    id: subscription.id,
    status: subscription.status,
    livemode: subscription.livemode,
    customerId:
      typeof subscription.customer === 'string' ? subscription.customer : subscription.customer.id,
    priceIds: subscription.items.data.map((item) => item.price.id),
    firebaseUid: subscription.metadata['firebaseUid'] ?? null,
    invoiceClientSecret:
      typeof invoice === 'object' && invoice !== null
        ? (invoice.confirmation_secret?.client_secret ?? null)
        : null,
    // Stripe keeps the pending setup intent on the subscription after the payment method is set, so the secret counts only while the intent waits for the user.
    setupClientSecret:
      typeof setup === 'object' && setup !== null && WAITING.has(setup.status)
        ? (setup.client_secret ?? null)
        : null,
  };
}

/** Cancels a trial only while the user has done nothing on it, read again just before: no payment method and a setup intent still waiting for one. */
async function cancelUnstartedTrial(stripe: Stripe, id: string): Promise<void> {
  const read = await stripe.subscriptions.retrieve(id, { expand: ['pending_setup_intent'] });
  const setup = read.pending_setup_intent;
  if (
    read.status !== 'trialing' ||
    read.default_payment_method !== null ||
    typeof setup !== 'object' ||
    setup?.status !== 'requires_payment_method'
  )
    throw new Error('the trial has been started');
  await stripe.subscriptions.cancel(id);
}

/**
 * The Stripe client for the subscription sheet function. A secret or restricted key of test or live mode is accepted and sets the
 * client's `mode`; anything else throws before a client exists, and the message never contains the value. No request is made here:
 * the client only talks to Stripe when one of its calls is used. Only the fields the function reads are copied out of each answer.
 */
export function createSubscriptionSheetStripeClient(
  secretKey: unknown,
): SubscriptionSheetStripeClient & KeyedStripeClient {
  assertStripeApiKey(secretKey);
  const stripe = new Stripe(secretKey, {
    apiVersion: STRIPE_API_VERSION,
    maxNetworkRetries: 2,
    timeout: HANDLER_STRIPE_TIMEOUT_MS,
  });
  return withKeyMode(secretKey, {
    customers: {
      create: (params, options) => stripe.customers.create(params, options),
      retrieve: async (id) => {
        const customer = await stripe.customers.retrieve(id);
        if (customer.deleted === true) return { deleted: true };
        const shipping = customer.shipping?.address;
        return {
          deleted: false,
          email: customer.email,
          ...(customer.address ? { address: customer.address } : {}),
          ...(shipping ? { shippingAddress: shipping } : {}),
        };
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
    prices: {
      async retrieve(id) {
        try {
          const price = await stripe.prices.retrieve(id);
          return {
            id: price.id,
            active: price.active,
            livemode: price.livemode,
            recurring: price.recurring === null ? null : { usage_type: price.recurring.usage_type },
          };
        } catch (error) {
          if (isMissing(error)) return null;
          throw error;
        }
      },
    },
    ephemeralKeys: {
      async create(params, options) {
        const key = await stripe.ephemeralKeys.create(
          { customer: params.customer },
          { apiVersion: options.apiVersion },
        );
        return { secret: key.secret, livemode: key.livemode };
      },
    },
    checkout: { sessions: checkoutSessionCalls(stripe) },
    subscriptions: {
      async list(params) {
        const found = await everyPage(
          stripe.subscriptions.list({
            customer: params.customer,
            price: params.price,
            status: 'all',
            limit: 100,
          }),
        );
        return found.map((s) => ({ id: s.id, status: s.status }));
      },
      async retrieve(id) {
        try {
          return copyOut(await stripe.subscriptions.retrieve(id, { expand: EXPAND }));
        } catch (error) {
          if (isMissing(error)) return null;
          throw error;
        }
      },
      async create(params, options) {
        const created = await stripe.subscriptions.create(
          {
            customer: params.customer,
            items: params.items.map((item) => ({ price: item.price, quantity: item.quantity })),
            payment_behavior: params.payment_behavior,
            payment_settings: params.payment_settings,
            metadata: { ...params.metadata },
            ...(params.automatic_tax === undefined ? {} : { automatic_tax: params.automatic_tax }),
            ...(params.trial_period_days === undefined
              ? {}
              : { trial_period_days: params.trial_period_days }),
            ...(params.trial_settings === undefined
              ? {}
              : { trial_settings: params.trial_settings }),
            expand: EXPAND,
          },
          { idempotencyKey: options.idempotencyKey },
        );
        const replayed = Object.entries(created.lastResponse.headers).some(
          ([name, value]) => name.toLowerCase() === 'idempotent-replayed' && value === 'true',
        );
        return { ...copyOut(created), replayed };
      },
      cancelUnpaid: (id) => cancelUnpaidSubscription(stripe, id),
      cancelTrial: (id) => cancelUnstartedTrial(stripe, id),
    },
  });
}
