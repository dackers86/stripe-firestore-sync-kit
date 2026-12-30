import { ownCustomerCheck, type CustomerMapping } from '../customers/own-customer.js';
import type { CustomerMetadata } from '../customers/extra-metadata.js';
import type { EventHandler, WebhookEvent } from '../webhook/handler.js';
import { orGone } from '../webhook/gone.js';
import type { EntitlementState, EntitlementStore, EntitlementsStripeClient } from './types.js';
import { isUserId } from '../user-id.js';
import type { ErasedUserStore } from '../erasure/erased-types.js';
import { assertErasedChoice, isErased } from '../erasure/is-erased.js';
import { clientMode, modeRefusal, withModeOnHandlers } from '../mode.js';
import { retryOnConflict, WriteConflictError } from '../retry-on-conflict.js';

export interface EntitlementHandlersInput {
  readonly stripe: EntitlementsStripeClient;
  readonly entitlements: EntitlementStore;
  /** The clock, in milliseconds since the epoch. Tests replace it. */
  readonly now?: () => number;
  /**
   * Required. The store that erasure writes to (see `createUserErasure`): an event for a user it names is skipped as `user_erased` and writes nothing, so a late
   * event cannot bring back the records of an erased user. Pass `false` only if no user is ever erased: events then write those records again.
   */
  readonly erased: ErasedUserStore | false;
  /**
   * Optional. The same `customerMetadata` the checkout functions and the subscription sync use. When set, the handler fetches the customer the object names and
   * stores nothing unless the customer carries every one of these entries exactly; any other is skipped as `not_own_customer`. Use it when two apps share one Stripe
   * account. It needs `stripe.customers.retrieve` (the clients of the kit have it) and costs one customer fetch for each event.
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

function deletedIdOf(event: WebhookEvent): unknown {
  const object = (event.data as { object?: unknown } | null | undefined)?.object;
  return (object as { id?: unknown } | null | undefined)?.id;
}

/**
 * The handlers for a customer's entitlements, to be passed as `handlers` to the webhook handler:
 * `entitlements.active_entitlement_summary.updated` and `customer.deleted` (join them with other handlers of that type through
 * `composeHandlers`). They are off unless created and passed in.
 *
 * The event only says which customer's entitlements changed. The handler fetches the customer (for the Firebase user id the checkout
 * function wrote into its metadata) and the customer's active entitlements from Stripe again, and stores the lookup keys, so the event body
 * never decides what a user may use. A revoked entitlement is simply missing from the list. A customer with no user id, an object
 * of another mode and a customer that is not the one the event named are skipped with a code and nothing is written. A deleted
 * customer has the features of its stored records emptied. When a customer has passed to another user, the stored record of the earlier user is
 * emptied (and marked `customerMoved`) after the new user's record is written, if the store has `holdersOf` and `release`, and only if it was not
 * written again since it was read. If the customer passes to another user while a delivery runs, the delivery starts over (up to three passes, then it fails so that
 * Stripe sends it again), so the user it first read is not left with features.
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
  const store = input.entitlements as Partial<EntitlementStore> | undefined;
  if (
    typeof store?.revision !== 'function' ||
    typeof store.apply !== 'function' ||
    typeof store.clearCustomer !== 'function'
  ) {
    throw new TypeError('entitlements must provide revision, apply and clearCustomer');
  }
  assertErasedChoice(input.erased);
  const isOwn = ownCustomerCheck(input.stripe, input.customerMetadata, input.customerMapping);
  const now = input.now ?? Date.now;
  const mode = clientMode(input.stripe);

  /** The customer is deleted: whatever is stored for it grants nothing any more. */
  const empty = async (id: string) =>
    (await input.entitlements.clearCustomer(id, now())) > 0
      ? undefined
      : { skipped: 'customer_deleted' };

  /** Answered by one pass when the customer passed to another user while it ran: the delivery starts over. */
  const START_OVER = Symbol('start over');

  const summaryPass = async (event: WebhookEvent) => {
    const id = customerIdOf(event);
    if (typeof id !== 'string' || !CUSTOMER_ID.test(id)) return { skipped: 'no_customer_id' };
    const customer = await orGone(() => input.stripe.customers.retrieve(id));
    if (customer === undefined) return { skipped: 'customer_gone' };
    // A deleted customer carries no `livemode` and no user id; the stored records are found by the customer id.
    if (customer.deleted === true && customer.id === id) return empty(id);
    const refused = modeRefusal(customer.livemode, mode);
    if (refused !== undefined) return { skipped: refused };
    if (customer.id !== id) return { skipped: 'object_mismatch' };
    const uid = (customer.metadata as Partial<Record<string, string>> | null | undefined)?.[
      'firebaseUid'
    ];
    if (!isUserId(uid)) return { skipped: 'no_user_id' };
    if (isOwn !== undefined && !(await isOwn(id))) return { skipped: 'not_own_customer' };
    if (await isErased(input.erased, uid)) return { skipped: 'user_erased' };
    // The list is the state: it is fetched after the record's revision is read, and written only on that revision, else fetched again.
    let holders: readonly { readonly uid: string; readonly revision: string }[] = [];
    const written = await retryOnConflict(async () => {
      // The other users' records that still name the customer, with their revisions, are read before the fetch like the user's own.
      holders = (await input.entitlements.holdersOf?.(id, uid)) ?? [];
      const revision = await input.entitlements.revision(uid);
      const observedAt = now();
      const active = await orGone(() => input.stripe.entitlements.listActive(id));
      if (active === undefined) return undefined;
      const state: EntitlementState = {
        customerId: id,
        features: [...new Set(active.lookupKeys.filter((key) => LOOKUP_KEY.test(key)))].sort(),
        truncated: active.truncated,
        observedAt,
      };
      return (await input.entitlements.apply(uid, state, revision)) === 'conflict'
        ? 'conflict'
        : state;
    });
    if (written === undefined) return { skipped: 'customer_gone' };
    if (written.features.length > 0 || holders.length > 0) {
      // The customer may have been deleted since it was read, and the deletion handled before there was a record: look once more.
      const later = await orGone(() => input.stripe.customers.retrieve(id));
      if (later === undefined || (later.deleted === true && later.id === id)) {
        await empty(id);
      } else if (later.deleted !== true && later.id === id) {
        const laterUid = (later.metadata as Partial<Record<string, string>> | null | undefined)?.[
          'firebaseUid'
        ];
        if (laterUid !== uid) {
          // The customer passed to another user while this delivery ran, so what was just written for this user is not theirs. Start over:
          // the next pass reads the new user and empties this user's record like any earlier holder's.
          return START_OVER;
        }
        // The customer still names this user, so the earlier users' records of it grant nothing. Each is emptied only on the revision read
        // before the fetch: a record written since (the customer passed back to that user) is left to the event that wrote it.
        for (const holder of holders) {
          await input.entitlements.release?.(holder.uid, id, holder.revision, written.observedAt);
        }
      }
    }
    return undefined;
  };

  const onSummary: EventHandler = async (event) => {
    for (let pass = 0; pass < 3; pass += 1) {
      const result = await summaryPass(event);
      if (result !== START_OVER) return result;
    }
    // The customer kept passing between users: fail, so that the delivery is sent again.
    throw new WriteConflictError();
  };

  const onDeleted: EventHandler = async (event) => {
    const id = deletedIdOf(event);
    if (typeof id !== 'string' || !CUSTOMER_ID.test(id)) return { skipped: 'no_customer_id' };
    // Stripe is asked, not the event body. A customer it no longer has at all is deleted too.
    const customer = await orGone(() => input.stripe.customers.retrieve(id));
    if (customer !== undefined) {
      if (customer.id !== id) return { skipped: 'object_mismatch' };
      if (customer.deleted !== true) return { skipped: 'customer_not_deleted' };
    }
    return empty(id);
  };
  return withModeOnHandlers(mode, {
    [ENTITLEMENT_EVENT_TYPE]: onSummary,
    'customer.deleted': onDeleted,
  });
}
