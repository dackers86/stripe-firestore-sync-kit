import { assertErasedChoice } from '../erasure/is-erased.js';
import type { EventHandler, WebhookEvent } from '../webhook/handler.js';
import { assertSubscriptionStore, syncSubscription, type SubscriptionSyncOptions } from './sync.js';
import type { UnlinkedStore } from './unlinked-types.js';
import { clientMode, withModeOnHandlers } from '../mode.js';

export interface UnlinkedAttachOptions extends SubscriptionSyncOptions {
  /** Where unlinked subscriptions are kept. The same store as the sync's `unlinked` option. */
  readonly unlinked: UnlinkedStore;
}

/** What one attach did. `remaining` counts the customer's records that still have no user link; `truncated` is true when the customer has more records than one run reads. */
export interface UnlinkedAttachResult {
  readonly attached: number;
  readonly remaining: number;
  readonly truncated: boolean;
}

/** The most unlinked subscriptions of one customer that one attach reads. */
export const MAX_ATTACH = 100;

const CUSTOMER_ID = /^cus_[A-Za-z0-9_]{1,200}$/;

/**
 * Attaches the unlinked subscriptions of one customer. Each one is fetched from Stripe again and goes through the normal subscription sync (the
 * same write, the same hook, so the claim is recomputed); when it is stored with a user its record is removed. A subscription whose customer
 * still has no user id, or that is not in the mode of the source, stays as it is. Running it twice changes nothing the second time, and a newer stored state is kept, as for any write.
 * A failure throws and the record stays, so a retry attaches it.
 */
export async function attachUnlinkedSubscriptions(
  options: UnlinkedAttachOptions,
  customerId: string,
): Promise<UnlinkedAttachResult> {
  if (!CUSTOMER_ID.test(customerId)) throw new TypeError('not a customer id');
  const { records, truncated } = await options.unlinked.listForCustomer(customerId, MAX_ATTACH);
  let attached = 0;
  let remaining = 0;
  for (const record of records) {
    const code = await syncSubscription(options, record.id);
    // an object of another mode is left as it is, like one with no user
    if (
      code === 'no_uid' ||
      code === 'live_refused' ||
      code === 'mode_mismatch' ||
      code === 'not_own_customer'
    )
      remaining += 1;
    else attached += 1;
  }
  return { attached, remaining, truncated };
}

/** How many unlinked subscriptions are kept, for monitoring: a number and no personal data. `atLeast` is true when there are more than `limit` (default 1000). */
export async function countUnlinkedSubscriptions(
  unlinked: UnlinkedStore,
  limit = 1000,
): Promise<{ readonly count: number; readonly atLeast: boolean }> {
  const { records, truncated } = await unlinked.list(limit);
  return { count: records.length, atLeast: truncated };
}

function customerIdOf(event: WebhookEvent): string | undefined {
  const data = event.data;
  if (typeof data !== 'object' || data === null) return undefined;
  const object = (data as { object?: unknown }).object;
  const id =
    typeof object === 'object' && object !== null ? (object as { id?: unknown }).id : undefined;
  return typeof id === 'string' && CUSTOMER_ID.test(id) ? id : undefined;
}

/**
 * Handlers for `customer.created` and `customer.updated` that attach the customer's unlinked subscriptions, to be joined with the other handlers
 * of those types (see `composeHandlers`). The event only names the customer; the user id is read from the customer when each subscription is fetched,
 * never from the event body. An event for a customer with no unlinked subscription is skipped as `no_unlinked`. The app can also call
 * `attachUnlinkedSubscriptions` itself, for example after it records the customer-to-user mapping.
 */
export function createUnlinkedAttachHandlers(
  options: UnlinkedAttachOptions,
): Record<'customer.created' | 'customer.updated', EventHandler> {
  const store = options.unlinked as Partial<UnlinkedStore> | undefined;
  if (
    typeof store?.listForCustomer !== 'function' ||
    typeof store.list !== 'function' ||
    typeof store.remove !== 'function' ||
    typeof store.put !== 'function' ||
    typeof store.revision !== 'function'
  ) {
    throw new TypeError('unlinked must provide revision, put, listForCustomer, list and remove');
  }
  assertErasedChoice(options.erased);
  assertSubscriptionStore(options.store);
  const handle: EventHandler = async (event) => {
    const customerId = customerIdOf(event);
    if (customerId === undefined) return { skipped: 'no_customer_id' };
    const result = await attachUnlinkedSubscriptions(options, customerId);
    if (result.attached === 0 && result.remaining === 0) return { skipped: 'no_unlinked' };
    if (result.attached === 0) return { skipped: 'still_unlinked' };
  };
  return withModeOnHandlers(clientMode(options.source), {
    'customer.created': handle,
    'customer.updated': handle,
  });
}
