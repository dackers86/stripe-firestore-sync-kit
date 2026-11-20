import type { EventHandler, WebhookEvent } from '../webhook/handler.js';
import type { SubscriptionSource, SubscriptionStore, SubscriptionWritten } from './types.js';

/** The event types that keep subscription state right: the subscription's own events and the invoice events that change its status. */
export const SUBSCRIPTION_EVENT_TYPES = [
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'customer.subscription.paused',
  'customer.subscription.resumed',
  'customer.subscription.trial_will_end',
  'invoice.paid',
  'invoice.payment_failed',
] as const;

export interface SubscriptionSyncLog {
  /** `written`, `skipped_older`, `skipped_terminal`, `no_subscription`, `not_found`, `live_refused` or `no_uid`. */
  readonly code: string;
  readonly subscriptionId?: string;
}

export interface SubscriptionSyncOptions {
  readonly source: SubscriptionSource;
  readonly store: SubscriptionStore;
  /** The clock in milliseconds since the epoch. Tests replace it. */
  readonly now?: () => number;
  readonly log?: (entry: SubscriptionSyncLog) => void;
  /**
   * Optional. Called after the store accepted the state (`written`), never for a skipped older or terminal write, so an out of order event
   * cannot reach it. A failure throws: the webhook answers 500 and Stripe delivers the event again, so the hook must be safe to run twice.
   */
  readonly afterWrite?: (subscription: SubscriptionWritten) => Promise<void>;
}

const SUBSCRIPTION_ID = /^sub_[A-Za-z0-9_]{1,200}$/;

function objectOf(event: WebhookEvent): Record<string, unknown> | undefined {
  const data = event.data;
  if (typeof data !== 'object' || data === null) return undefined;
  const object = (data as { object?: unknown }).object;
  return typeof object === 'object' && object !== null && !Array.isArray(object)
    ? (object as Record<string, unknown>)
    : undefined;
}

function idOf(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && value !== null) {
    const id = (value as { id?: unknown }).id;
    return typeof id === 'string' ? id : undefined;
  }
  return undefined;
}

/**
 * Finds which subscription an event is about. This is the only thing taken from the event: a subscription event names it as its
 * object, an invoice event names it under `parent.subscription_details.subscription`. No state is read from the event body.
 */
export function subscriptionIdOf(event: WebhookEvent): string | undefined {
  const object = objectOf(event);
  if (object === undefined) return undefined;
  let candidate: string | undefined;
  if (event.type.startsWith('customer.subscription.')) candidate = idOf(object);
  else {
    const parent = object['parent'];
    const details =
      typeof parent === 'object' && parent !== null
        ? (parent as { subscription_details?: unknown }).subscription_details
        : undefined;
    candidate =
      typeof details === 'object' && details !== null
        ? idOf((details as { subscription?: unknown }).subscription)
        : undefined;
  }
  return candidate !== undefined && SUBSCRIPTION_ID.test(candidate) ? candidate : undefined;
}

/**
 * Handlers for the webhook handler's `handlers` option. Each one treats the event as a notification: it fetches the subscription from
 * Stripe again and writes that state, so an old event can never put old state in place. The fetch time is taken before the request,
 * and the store keeps newer state (see `decideWrite`). A subscription without a user id, a live-mode subscription, or one Stripe does
 * not know is skipped without a write, and the event is recorded as skipped with a fixed code. A failed fetch or write throws, so the webhook answers 500 and Stripe sends the event again.
 */
export function createSubscriptionHandlers(
  options: SubscriptionSyncOptions,
): Record<(typeof SUBSCRIPTION_EVENT_TYPES)[number], EventHandler> {
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => undefined);
  const handle: EventHandler = async (event) => {
    const subscriptionId = subscriptionIdOf(event);
    if (subscriptionId === undefined) {
      log({ code: 'no_subscription' });
      return { skipped: 'no_subscription' };
    }
    const fetchedAtMs = now();
    const snapshot = await options.source.retrieve(subscriptionId);
    if (snapshot === null) {
      log({ code: 'not_found', subscriptionId });
      return { skipped: 'not_found' };
    }
    if (snapshot.livemode) {
      log({ code: 'live_refused', subscriptionId });
      return { skipped: 'live_refused' };
    }
    if (snapshot.uid === undefined) {
      log({ code: 'no_uid', subscriptionId });
      return { skipped: 'no_uid' };
    }
    const stored = { ...snapshot, uid: snapshot.uid };
    const result = await options.store.upsert(stored, fetchedAtMs);
    log({ code: result, subscriptionId });
    if (result === 'written' && options.afterWrite !== undefined) await options.afterWrite(stored);
  };
  return {
    'customer.subscription.created': handle,
    'customer.subscription.updated': handle,
    'customer.subscription.deleted': handle,
    'customer.subscription.paused': handle,
    'customer.subscription.resumed': handle,
    'customer.subscription.trial_will_end': handle,
    'invoice.paid': handle,
    'invoice.payment_failed': handle,
  };
}
