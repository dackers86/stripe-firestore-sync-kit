import Stripe from 'stripe';
import { STRIPE_API_VERSION } from '../checkout/stripe-client.js';
import { HANDLER_STRIPE_TIMEOUT_MS } from '../stripe-timeout.js';
import { assertStripeApiKey, withKeyMode, type KeyedStripeClient } from '../api-key.js';
import type { SubscriptionSnapshot, SubscriptionSource } from './types.js';
import { isUserId } from '../user-id.js';

/** The parts of a Stripe subscription (with its customer expanded) that the kit reads. A `Stripe.Subscription` fits this shape. */
export interface RetrievedSubscription {
  readonly id: string;
  readonly status: string;
  readonly livemode: boolean;
  readonly cancel_at_period_end: boolean;
  /** Seconds since the epoch; null or absent when no end is set. */
  readonly cancel_at?: number | null;
  /** Seconds since the epoch; null or absent when cancellation was not asked for. */
  readonly canceled_at?: number | null;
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
      /** Absent for an item with no quantity, such as a metered price. */
      readonly quantity?: number;
    }[];
  };
  /** The pause of payment collection; null or absent when collection is not paused. */
  readonly pause_collection?: {
    readonly behavior: string;
    readonly resumes_at: number | null;
  } | null;
  /** Null or absent when no invoice needs attention. `invoice` is an id, or the invoice when it was expanded. */
  readonly collection_details?: {
    readonly requires_attention?: {
      readonly reason?: string;
      readonly failed_invoice_finalization?: {
        readonly invoice?: string | { readonly id: string } | null;
        readonly failed_at?: number | null;
      } | null;
    } | null;
  } | null;
}

/** The one Stripe call the source makes. */
export interface SubscriptionsApi {
  readonly subscriptions: {
    retrieve(id: string, params: { expand: string[] }): Promise<RetrievedSubscription>;
  };
}

function isMissing(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const fields = error as { code?: unknown; statusCode?: unknown };
  return fields.code === 'resource_missing' || fields.statusCode === 404;
}

const WORD = /^[a-z_]{1,40}$/;
const isCount = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= 0;

/** The pause of payment collection as it is kept: a plain behaviour word and the resume time, else nothing. */
function pauseOf(pause: RetrievedSubscription['pause_collection']) {
  if (pause === undefined || pause === null || !WORD.test(pause.behavior)) return null;
  return {
    behavior: pause.behavior,
    resumesAt: isCount(pause.resumes_at) ? pause.resumes_at : null,
  };
}

/** What needs attention, as it is kept: Stripe's reason word, the failed invoice's id and the failure time, else nothing. */
function attentionOf(details: RetrievedSubscription['collection_details']) {
  const attention = details?.requires_attention;
  if (attention === undefined || attention === null) return null;
  if (typeof attention.reason !== 'string' || !WORD.test(attention.reason)) return null;
  const failed = attention.failed_invoice_finalization;
  const invoice = failed?.invoice;
  const invoiceId = typeof invoice === 'string' ? invoice : (invoice?.id ?? null);
  return {
    reason: attention.reason,
    invoiceId: typeof invoiceId === 'string' && invoiceId !== '' ? invoiceId : null,
    failedAt: isCount(failed?.failed_at) ? failed.failed_at : null,
  };
}

/** The text values of a metadata object, as a plain copy. */
function textEntries(metadata: Readonly<Record<string, unknown>> | null | undefined) {
  return Object.fromEntries(
    Object.entries(metadata ?? {}).filter(([, value]) => typeof value === 'string') as [
      string,
      string,
    ][],
  );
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
    uid: isUserId(candidate) ? candidate : undefined,
    ...(typeof customer !== 'string' && customer.deleted === true ? { customerDeleted: true } : {}),
    ...(typeof customer !== 'string' && customer.deleted !== true && customer.metadata
      ? { customerMetadata: textEntries(customer.metadata) }
      : {}),
    status: subscription.status,
    priceIds: subscription.items.data.flatMap((item) =>
      item.price === null ? [] : [item.price.id],
    ),
    currentPeriodEnd: ends.length === 0 ? null : Math.max(...ends),
    cancelAtPeriodEnd: subscription.cancel_at_period_end,
    cancelAt: subscription.cancel_at ?? null,
    canceledAt: subscription.canceled_at ?? null,
    trialEnd: subscription.trial_end ?? null,
    created: subscription.created ?? null,
    items: subscription.items.data.flatMap((item) =>
      item.price === null
        ? []
        : [{ priceId: item.price.id, quantity: isCount(item.quantity) ? item.quantity : null }],
    ),
    pauseCollection: pauseOf(subscription.pause_collection),
    requiresAttention: attentionOf(subscription.collection_details),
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
 * The source over the real Stripe API. Like the checkout client it takes a secret or restricted key, whose mode becomes `mode`, throws before a client exists for anything else, and makes no request until `retrieve` is called.
 */
export function createStripeSubscriptionSource(
  secretKey: unknown,
): SubscriptionSource & KeyedStripeClient {
  assertStripeApiKey(secretKey);
  const stripe = new Stripe(secretKey, {
    apiVersion: STRIPE_API_VERSION,
    maxNetworkRetries: 2,
    timeout: HANDLER_STRIPE_TIMEOUT_MS,
  });
  return withKeyMode(
    secretKey,
    createSubscriptionSource({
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
    }),
  );
}
