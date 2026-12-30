import type { EventHandler, WebhookEvent } from '../webhook/handler.js';
import type {
  SubscriptionSnapshot,
  SubscriptionSource,
  SubscriptionStore,
  SubscriptionWritten,
} from './types.js';
import type { UnlinkedStore } from './unlinked-types.js';
import type { ErasedUserStore } from '../erasure/erased-types.js';
import { assertErasedChoice, isErased } from '../erasure/is-erased.js';
import { subscriptionRefOfInvoice } from '../invoices/subscription-ref.js';
import { clientMode, modeRefusal, withModeOnHandlers } from '../mode.js';
import { retryOnConflict } from '../retry-on-conflict.js';
import { checkedCustomerMetadata, type CustomerMetadata } from '../customers/extra-metadata.js';
import {
  checkedCustomerMapping,
  isMappedCustomer,
  type CustomerMapping,
} from '../customers/own-customer.js';

/** The event types that keep subscription state right: the subscription's own events and the invoice events that change its status. */
export const SUBSCRIPTION_EVENT_TYPES = [
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'customer.subscription.paused',
  'customer.subscription.resumed',
  'customer.subscription.trial_will_end',
  'customer.subscription.pending_update_applied',
  'customer.subscription.pending_update_expired',
  'invoice.paid',
  'invoice.payment_failed',
  'invoice.finalization_failed',
  'invoice.finalized',
] as const;

/**
 * The Checkout event that also syncs a subscription: a completed session in subscription mode names its subscription, which is then fetched and
 * stored before the endpoint answers. Stripe holds the buyer's redirect while the endpoint answers this event, so the usual case is stored by the
 * time the success page opens. A session in any other mode is skipped with `not_a_subscription`.
 */
export const SUBSCRIPTION_SESSION_EVENT = 'checkout.session.completed';

export interface SubscriptionSyncLog {
  /** `written`, `conflict` (the record changed during the fetch, which is made again), `skipped_terminal`, `no_subscription`, `not_found`, `live_refused`, `mode_mismatch`, `no_uid`, `not_own_customer` or `user_erased`. */
  readonly code: string;
  readonly subscriptionId?: string;
  /** On `no_uid`, when an unlinked store is set: how many unlinked subscriptions are kept now, counting at most 100. */
  readonly unlinkedCount?: number;
}

export interface SubscriptionSyncOptions {
  readonly source: SubscriptionSource;
  readonly store: SubscriptionStore;
  /** The clock in milliseconds since the epoch. Tests replace it. */
  readonly now?: () => number;
  readonly log?: (entry: SubscriptionSyncLog) => void;
  /**
   * Optional. Called after the store accepted the state (`written`), never for a skipped older or terminal write, so an out of order event
   * cannot reach it. When the subscription has moved from one user to another (and the store has `storedUser`), it also runs for the user it left, so that
   * user's claim and access are worked out again; it does not run for an erased user. A failure throws: the webhook answers 500 and Stripe delivers the event again, so the hook must be safe to run twice. A store that can settle the move (`storedUser` and `settleMoved`, as the kit's stores do) keeps the user the subscription left with the state until that user's run has succeeded, so the delivery again repeats the hook for the new user and for each user still waiting. A store that cannot tries the user it left once.
   */
  readonly afterWrite?: (subscription: SubscriptionWritten) => Promise<void>;
  /**
   * Optional. Where a subscription with no user link is kept (see `createUnlinkedAttachHandlers`). Without it such a subscription is only logged as
   * `no_uid` and skipped. With it the record is kept until the link appears; a subscription that is stored with a user, or that Stripe no longer has,
   * has its record removed.
   */
  readonly unlinked?: UnlinkedStore;
  /**
   * Required. The store that erasure writes to: a subscription of a user it names is not stored, its unlinked record is removed, and the event is skipped as
   * `user_erased`. Pass `false` only if no user is ever erased: events then write those records again.
   */
  readonly erased: ErasedUserStore | false;
  /**
   * Optional. The same `customerMetadata` the checkout functions use. When set, a subscription is stored only if its customer carries every one of these
   * entries exactly; any other is skipped as `not_own_customer` with nothing stored and no hook run. Use it when two apps share one Stripe account (the
   * user id alone cannot tell whose customer it is). Customers made before you set it lack the entries and are skipped until you add them.
   */
  readonly customerMetadata?: CustomerMetadata;
  /**
   * Optional, off by default; it adds to `customerMetadata` and does nothing without it. The user-to-customer mapping this deployment keeps (the store the
   * checkout functions use; only its `get` is called). With it, a customer without the `customerMetadata` entries still counts as this deployment's own when the
   * mapping holds that exact customer for the user id in the customer's own metadata. Only the mapping is read, never a stored customer record. Use it for
   * customers made before `customerMetadata` was set.
   */
  readonly customerMapping?: CustomerMapping;
}

const UNLINKED_LOG_LIMIT = 100;
/** The most users a subscription keeps waiting for their run: the latest ones. */
const MOVED_FROM_LIMIT = 20;

export function assertUnlinkedRevision(unlinked: unknown): void {
  const given = unlinked as Partial<UnlinkedStore> | undefined;
  if (given !== undefined && typeof given.revision !== 'function') {
    throw new TypeError('unlinked must provide revision');
  }
}

export function assertSubscriptionStore(store: unknown): void {
  const given = store as Partial<SubscriptionStore> | undefined;
  if (typeof given?.revision !== 'function' || typeof given.upsert !== 'function') {
    throw new TypeError('store must provide revision and upsert');
  }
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
 * object, an invoice event names it under `parent.subscription_details.subscription` or, in the older shape, at the top level (see `subscriptionRefOfInvoice`). No state is read from the event body.
 */
export function subscriptionIdOf(event: WebhookEvent): string | undefined {
  const object = objectOf(event);
  if (object === undefined) return undefined;
  let candidate: string | undefined;
  if (event.type.startsWith('customer.subscription.')) candidate = idOf(object);
  else if (event.type === SUBSCRIPTION_SESSION_EVENT) {
    candidate = object['mode'] === 'subscription' ? idOf(object['subscription']) : undefined;
  } else candidate = idOf(subscriptionRefOfInvoice(object)); // current shape, else the older top-level field
  return candidate !== undefined && SUBSCRIPTION_ID.test(candidate) ? candidate : undefined;
}

/**
 * Fetches one subscription from Stripe and stores its state, the one path every subscription write takes. A write is made only if the record is
 * unchanged since just before the fetch; else it starts over, and after the last attempt it throws `WriteConflictError`. Resolves the code that was logged:
 * `written`, `skipped_terminal`, `not_found`, `live_refused`, `mode_mismatch` or `no_uid`. With an `unlinked` store, a subscription with no user is
 * kept there, and the record of one that is stored with a user (or that Stripe does not have) is removed after the write and the hook have succeeded.
 */
export async function syncSubscription(
  options: SubscriptionSyncOptions,
  subscriptionId: string,
): Promise<string> {
  assertErasedChoice(options.erased);
  const customerMetadata = checkedCustomerMetadata(options.customerMetadata);
  const customerMapping = checkedCustomerMapping(options.customerMapping);
  return retryOnConflict(() =>
    syncOnce(
      {
        ...options,
        ...(customerMetadata === undefined ? {} : { customerMetadata }),
        ...(customerMapping === undefined ? {} : { customerMapping }),
      },
      subscriptionId,
    ),
  );
}

/**
 * A fetched subscription that has no user id (its customer was deleted, or the user id was removed from it) gets the user id the store
 * already holds for it, when that record is for the same customer. A store without `storedUser` leaves the snapshot as it is.
 */
async function withStoredUser(
  options: SubscriptionSyncOptions,
  snapshot: SubscriptionSnapshot,
): Promise<SubscriptionSnapshot> {
  if (snapshot.uid !== undefined || options.store.storedUser === undefined) return snapshot;
  const stored = await options.store.storedUser(snapshot.id);
  return stored !== undefined && stored.customerId === snapshot.customerId
    ? { ...snapshot, uid: stored.uid }
    : snapshot;
}

/** One attempt: the revision, then the fetch, then the write. */
async function syncOnce(options: SubscriptionSyncOptions, subscriptionId: string): Promise<string> {
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => undefined);
  // both revisions are read before the fetch
  const revision = await options.store.revision(subscriptionId);
  const kept = await options.unlinked?.revision(subscriptionId);
  const fetchedAtMs = now();
  const fetched = await options.source.retrieve(subscriptionId);
  const snapshot = fetched === null ? null : await withStoredUser(options, fetched);
  if (snapshot === null) {
    await options.unlinked?.remove(subscriptionId);
    log({ code: 'not_found', subscriptionId });
    return 'not_found';
  }
  const refused = modeRefusal(snapshot.livemode, clientMode(options.source));
  if (refused !== undefined) {
    const code = refused === 'live_object' ? 'live_refused' : refused;
    log({ code, subscriptionId });
    return code; // nothing is written or removed for an object of another mode
  }
  const required = Object.entries(options.customerMetadata ?? {});
  // A deleted customer carries no metadata to check, so only a subscription this deployment already stores for that customer is let through.
  const heldBefore =
    required.length > 0 && snapshot.customerDeleted === true
      ? (await options.store.storedUser?.(subscriptionId))?.customerId === snapshot.customerId
      : true;
  if (
    required.length > 0 &&
    (snapshot.customerDeleted === true
      ? !heldBefore
      : required.some(([key, value]) => snapshot.customerMetadata?.[key] !== value) &&
        // a customer without the entries is still own when the mapping holds it for the user the subscription names
        !(
          options.customerMapping !== undefined &&
          (await isMappedCustomer(options.customerMapping, snapshot.uid, snapshot.customerId))
        ))
  ) {
    // another app's customer on a shared account: nothing is stored, kept or run for it
    log({ code: 'not_own_customer', subscriptionId });
    return 'not_own_customer';
  }
  if (snapshot.uid === undefined) {
    if (snapshot.customerDeleted === true) {
      // a deleted customer can never be linked to a user: keep nothing about it, and drop a record kept earlier
      await options.unlinked?.remove(subscriptionId);
      log({ code: 'no_uid', subscriptionId });
      return 'no_uid';
    }
    if (options.unlinked === undefined || kept === undefined) {
      log({ code: 'no_uid', subscriptionId });
      return 'no_uid';
    }
    const result = await options.unlinked.put(
      {
        id: subscriptionId,
        customerId: snapshot.customerId,
        status: snapshot.status,
        priceIds: snapshot.priceIds,
        observedAtMs: fetchedAtMs,
      },
      kept,
    );
    // A write that stored the subscription with a user since the revision was read may have removed the unlinked record before this one was
    // written. Looked at after the write: a later such write removes the record itself.
    if (result === 'conflict' || (await options.store.revision(subscriptionId)) !== revision) {
      log({ code: 'conflict', subscriptionId });
      return 'conflict';
    }
    const unlinked = await options.unlinked.list(UNLINKED_LOG_LIMIT);
    log({ code: 'no_uid', subscriptionId, unlinkedCount: unlinked.records.length });
    return 'no_uid';
  }
  if (await isErased(options.erased, snapshot.uid)) {
    await options.unlinked?.remove(subscriptionId);
    log({ code: 'user_erased', subscriptionId });
    return 'user_erased';
  }
  const stored: SubscriptionWritten = { ...snapshot, uid: snapshot.uid };
  delete (stored as { customerMetadata?: unknown }).customerMetadata; // read for the check only, never stored
  // who held the subscription before: the write is made only on the revision read at the start, so this is still true when it is written
  const before = await options.store.storedUser?.(subscriptionId);
  // The users the subscription left whose run has not succeeded yet: an earlier one that is still waiting, and the one it leaves now. A store that can
  // settle them keeps the list with the state, so a delivery again after a failed run still reaches them; the user it comes back to is not one of them.
  const waiting = new Set(before?.movedFrom ?? []);
  if (before !== undefined && before.uid !== stored.uid) waiting.add(before.uid);
  waiting.delete(stored.uid);
  const left = [...waiting].slice(-MOVED_FROM_LIMIT);
  // The list is kept only while a hook can settle it: with no hook nothing would ever remove it, and the user the subscription moved to could read
  // the id of the user it left. A write with no list also clears a list stored earlier.
  const keeps = options.store.settleMoved !== undefined && options.afterWrite !== undefined;
  const result = await options.store.upsert(
    keeps && left.length > 0 ? { ...stored, movedFrom: left } : stored,
    fetchedAtMs,
    revision,
  );
  log({ code: result, subscriptionId });
  if (result === 'conflict') return result;
  if (result === 'written' && options.afterWrite !== undefined) {
    await options.afterWrite(stored);
    // a subscription that moved to another user no longer counts for the user it left: that user's access is worked out again too
    for (const uid of left) {
      if (!(await isErased(options.erased, uid))) await options.afterWrite({ ...stored, uid });
      await options.store.settleMoved?.(subscriptionId, [uid]);
    }
  } else if (result === 'skipped_terminal' && options.afterWrite !== undefined && keeps) {
    // nothing is written for a final state, but the users that still wait on the stored record are worked out and settled, so that the list does not stay
    for (const uid of before?.movedFrom ?? []) {
      if (uid !== stored.uid && !(await isErased(options.erased, uid))) {
        await options.afterWrite({ ...stored, uid });
      }
      await options.store.settleMoved?.(subscriptionId, [uid]);
    }
  }
  await options.unlinked?.remove(subscriptionId);
  return result;
}

/**
 * Handlers for the webhook handler's `handlers` option. Each one treats the event as a notification: it fetches the subscription from
 * Stripe again and writes that state, so an old event can never put old state in place. The record's revision is read before the request,
 * and a write is made only on that revision (see `decideWrite`). A subscription without a user id, a subscription of another mode than the source's, or one Stripe does
 * not know is skipped without a write, and the event is recorded as skipped with a fixed code; with the `unlinked` option a subscription without a user id is kept so that it can be attached later. A failed fetch or write throws, so the webhook answers 500 and Stripe sends the event again.
 */
export function createSubscriptionHandlers(
  options: SubscriptionSyncOptions,
): Record<
  (typeof SUBSCRIPTION_EVENT_TYPES)[number] | typeof SUBSCRIPTION_SESSION_EVENT,
  EventHandler
> {
  assertErasedChoice(options.erased);
  assertSubscriptionStore(options.store);
  assertUnlinkedRevision(options.unlinked);
  const handle: EventHandler = async (event) => {
    const subscriptionId = subscriptionIdOf(event);
    if (subscriptionId === undefined) {
      (options.log ?? (() => undefined))({ code: 'no_subscription' });
      return { skipped: 'no_subscription' };
    }
    const code = await syncSubscription(options, subscriptionId);
    if (
      code === 'not_found' ||
      code === 'live_refused' ||
      code === 'mode_mismatch' ||
      code === 'no_uid' ||
      code === 'not_own_customer' ||
      code === 'user_erased'
    ) {
      return { skipped: code };
    }
  };
  const onSession: EventHandler = (event) =>
    objectOf(event)?.['mode'] === 'subscription'
      ? handle(event)
      : Promise.resolve({ skipped: 'not_a_subscription' });
  return withModeOnHandlers(clientMode(options.source), {
    [SUBSCRIPTION_SESSION_EVENT]: onSession,
    'customer.subscription.created': handle,
    'customer.subscription.updated': handle,
    'customer.subscription.deleted': handle,
    'customer.subscription.paused': handle,
    'customer.subscription.resumed': handle,
    'customer.subscription.trial_will_end': handle,
    'customer.subscription.pending_update_applied': handle,
    'customer.subscription.pending_update_expired': handle,
    'invoice.paid': handle,
    'invoice.payment_failed': handle,
    'invoice.finalization_failed': handle,
    'invoice.finalized': handle,
  });
}
