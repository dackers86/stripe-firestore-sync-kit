import Stripe from 'stripe';
import { STRIPE_API_VERSION } from '../checkout/stripe-client.js';
import { assertTestModeKey } from '../test-key.js';
import type { SubscriptionSnapshot, SubscriptionSource } from './types.js';

/** The parts of a Stripe subscription (with its customer expanded) that the kit reads. A `Stripe.Subscription` fits this shape. */
export interface RetrievedSubscription {
  readonly id: string;
  readonly status: string;
  readonly livemode: boolean;
  readonly cancel_at_period_end: boolean;
  /** Seconds since the epoch; null or absent when there is no trial. */
  readonly trial_end?: number | null;
  /** Seconds since the epoch. */
  readonly created?: number;
  readonly metadata: Readonly<Record<string, string>>;
  readonly customer:
    | string
    | {
        readonly id: string;
        readonly deleted?: boolean;
        readonly metadata?: Readonly<Record<string, string>> | null;
      };
  readonly items: {
    readonly data: readonly {
      readonly current_period_end: number;
      readonly price: { readonly id: string } | null;
    }[];
  };
}

/** The one Stripe call the source makes. */
export interface SubscriptionsApi {
  readonly subscriptions: {
    retrieve(id: string, params: { expand: string[] }): Promise<RetrievedSubscription>;
  };
}

const UID = /^[^\p{C}\s]{1,128}$/u;

function isMissing(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const fields = error as { code?: unknown; statusCode?: unknown };
  return fields.code === 'resource_missing' || fields.statusCode === 404;
}

/** Reduces a fetched subscription to the fields the kit keeps. The user id is read from the subscription's metadata, then from its customer's. */
export function toSnapshot(subscription: RetrievedSubscription): SubscriptionSnapshot {
  const customer = subscription.customer;
  const customerId = typeof customer === 'string' ? customer : customer.id;
  const customerUid =
    typeof customer === 'string' || customer.deleted === true
      ? undefined
      : customer.metadata?.['firebaseUid'];
  const candidate = subscription.metadata['firebaseUid'] ?? customerUid;
  const ends = subscription.items.data.map((item) => item.current_period_end);
  return {
    id: subscription.id,
    customerId,
    uid: typeof candidate === 'string' && UID.test(candidate) ? candidate : undefined,
    status: subscription.status,
    priceIds: subscription.items.data.flatMap((item) =>
      item.price === null ? [] : [item.price.id],
    ),
    currentPeriodEnd: ends.length === 0 ? null : Math.max(...ends),
    cancelAtPeriodEnd: subscription.cancel_at_period_end,
    trialEnd: subscription.trial_end ?? null,
    created: subscription.created ?? null,
    livemode: subscription.livemode,
  };
}

/** A subscription source over any client that has `subscriptions.retrieve`. A subscription Stripe does not know resolves null; any other error is thrown. */
export function createSubscriptionSource(api: SubscriptionsApi): SubscriptionSource {
  return {
    async retrieve(subscriptionId) {
      try {
        return toSnapshot(
          await api.subscriptions.retrieve(subscriptionId, { expand: ['customer'] }),
        );
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    },
  };
}

/**
 * The source over the real Stripe API. Like the checkout client it takes a test-mode secret key only, throws before a client exists
 * for anything else, and makes no request until `retrieve` is called.
 */
export function createStripeSubscriptionSource(secretKey: unknown): SubscriptionSource {
  assertTestModeKey(secretKey);
  const stripe = new Stripe(secretKey, { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 2 });
  return createSubscriptionSource({
    subscriptions: {
      async retrieve(id, params) {
        const found = await stripe.subscriptions.retrieve(id, params);
        const customer = found.customer;
        return {
          ...found,
          customer:
            typeof customer === 'string'
              ? customer
              : customer.deleted === true
                ? { id: customer.id, deleted: true }
                : { id: customer.id, metadata: customer.metadata },
        };
      },
    },
  });
}
