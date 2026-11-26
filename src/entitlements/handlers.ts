import type { EventHandler, WebhookEvent } from '../webhook/handler.js';
import { orGone } from '../webhook/gone.js';
import type { EntitlementState, EntitlementStore, EntitlementsStripeClient } from './types.js';
import { isUserId } from '../user-id.js';
import type { ErasedUserStore } from '../erasure/erased-types.js';
import { isErased } from '../erasure/is-erased.js';
import { clientMode, modeRefusal, withModeOnHandlers } from '../mode.js';

export interface EntitlementHandlersInput {
  readonly stripe: EntitlementsStripeClient;
  readonly entitlements: EntitlementStore;
  /** The clock, in milliseconds since the epoch. Tests replace it. */
  readonly now?: () => number;
  /**
   * Optional. The store that erasure writes to (see `createUserErasure`): an event for a user it names is skipped as `user_erased` and writes nothing, so a late
   * event cannot bring back the records of an erased user. Without it every event is handled as before.
   */
  readonly erased?: ErasedUserStore;
}

/** The event type Stripe sends when a customer's entitlements change. */
export const ENTITLEMENT_EVENT_TYPE = 'entitlements.active_entitlement_summary.updated';

const CUSTOMER_ID = /^cus_[A-Za-z0-9_]{1,200}$/;
/** Stripe allows a lookup key of up to 80 characters; the kit keeps only plain ones. */
const LOOKUP_KEY = /^[A-Za-z0-9_.-]{1,80}$/;

function customerIdOf(event: WebhookEvent): unknown {
  const data = event.data;
  if (typeof data !== 'object' || data === null) return undefined;
  const object = (data as { object?: unknown }).object;
  if (typeof object !== 'object' || object === null) return undefined;
  const customer = (object as { customer?: unknown }).customer;
  return typeof customer === 'object' && customer !== null
    ? (customer as { id?: unknown }).id
    : customer;
}

/**
 * The handler for a customer's entitlement summary, to be passed as `handlers` to the webhook handler:
 * `entitlements.active_entitlement_summary.updated`. It is off unless it is created and passed in.
 *
 * The event only says which customer's entitlements changed. The handler fetches the customer (for the Firebase user id the checkout
 * function wrote into its metadata) and the customer's active entitlements from Stripe again, and stores the lookup keys, so the event body
 * never decides what a user may use. A revoked entitlement is simply missing from the list. A customer with no user id, a deleted
 * customer, a live-mode object and a customer that is not the one the event named are skipped with a code and nothing is written.
 */
export function createEntitlementHandlers(
  input: EntitlementHandlersInput,
): Record<string, EventHandler> {
  const client = input.stripe as
    { customers?: { retrieve?: unknown }; entitlements?: { listActive?: unknown } } | undefined;
  if (
    typeof client?.customers?.retrieve !== 'function' ||
    typeof client.entitlements?.listActive !== 'function'
  ) {
    throw new TypeError('stripe must provide customers.retrieve and entitlements.listActive');
  }
  if (typeof (input.entitlements as Partial<EntitlementStore> | undefined)?.apply !== 'function') {
    throw new TypeError('entitlements must provide apply');
  }
  const now = input.now ?? Date.now;
  const mode = clientMode(input.stripe);

  const onSummary: EventHandler = async (event) => {
    const id = customerIdOf(event);
    if (typeof id !== 'string' || !CUSTOMER_ID.test(id)) return { skipped: 'no_customer_id' };
    const observedAt = now(); // taken before the fetch: a later fetch always carries a later time
    const customer = await orGone(() => input.stripe.customers.retrieve(id));
    if (customer === undefined) return { skipped: 'customer_gone' };
    // A deleted customer carries no `livemode`; it is never written.
    if (customer.deleted === true && customer.id === id) return { skipped: 'customer_deleted' };
    const refused = modeRefusal(customer.livemode, mode);
    if (refused !== undefined) return { skipped: refused };
    if (customer.id !== id) return { skipped: 'object_mismatch' };
    const uid = (customer.metadata as Partial<Record<string, string>> | null | undefined)?.[
      'firebaseUid'
    ];
    if (!isUserId(uid)) return { skipped: 'no_user_id' };
    if (await isErased(input.erased, uid)) return { skipped: 'user_erased' };
    const active = await orGone(() => input.stripe.entitlements.listActive(id));
    if (active === undefined) return { skipped: 'customer_gone' };
    const state: EntitlementState = {
      customerId: id,
      features: [...new Set(active.lookupKeys.filter((key) => LOOKUP_KEY.test(key)))].sort(),
      truncated: active.truncated,
      observedAt,
    };
    await input.entitlements.apply(uid, state);
    return undefined;
  };
  return withModeOnHandlers(mode, { [ENTITLEMENT_EVENT_TYPE]: onSummary });
}
