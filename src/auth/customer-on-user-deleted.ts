import type { RemovableCustomerStore } from '../checkout/types.js';
import { assertBillingClient, cancelsSubscriptions, endBilling } from '../erasure/end-billing.js';
import type { BillingStripeClient } from '../erasure/types.js';
import type { AuthCustomerLogEntry } from './customer-on-user-created.js';
import { isUserId } from '../user-id.js';

export interface UserDeletedOptions {
  /** The user-to-customer mapping the checkout function and the user-created handler use. */
  readonly store: RemovableCustomerStore;
  /** Needed unless `cancelSubscriptions` is false: see `createErasureStripeClient`. */
  readonly stripe?: BillingStripeClient;
  /**
   * On by default. Before the mapping is removed, the customer it names has its open Checkout Sessions expired and its subscription schedules and
   * subscriptions canceled at once, with no final invoice and no proration; this cannot be undone. If something can still bill, the handler rejects
   * and keeps the mapping. Set false to leave Stripe as it is: the user then goes on being billed unless you end the subscriptions yourself.
   */
  readonly cancelSubscriptions?: boolean;
  /** `mapping_removed`, `mapping_absent` or `invalid_user`; fixed codes only. */
  readonly log?: (entry: AuthCustomerLogEntry) => void;
}

/** The part of a user-deleted event that the handler reads: the deleted user's id. Anything else in it is ignored. */
export interface UserDeletedEvent {
  readonly id?: string;
  readonly data?: { readonly uid?: unknown };
}

/**
 * The handler for a Firebase Auth user-deleted trigger: it ends what can still bill the deleted user's customer (see `cancelSubscriptions`), then
 * removes the customer mapping. Payment, invoice, subscription, entitlement and event records stay, and the Stripe customer is not deleted. A repeat
 * delivery finds no mapping and changes nothing. An event with no usable user id is skipped. A failure of the store or of Stripe rejects and keeps
 * the mapping, so a platform that retries delivers the event again, which is safe.
 *
 * Deleting many users at once with the Admin SDK (`deleteUsers`) does not fire the trigger, so those users' mappings stay until `createDeletedUsersCheck` finds them or they are removed by hand.
 */
export function createCustomerOnUserDeleted(
  options: UserDeletedOptions,
): (event: UserDeletedEvent) => Promise<void> {
  const store = options.store as Partial<RemovableCustomerStore> | undefined;
  if (typeof store?.remove !== 'function') {
    throw new TypeError('store must provide remove');
  }
  const remove = store.remove.bind(store);
  const cancelling = cancelsSubscriptions(options.cancelSubscriptions);
  const billing: unknown = options.stripe;
  if (cancelling) {
    assertBillingClient(billing);
    if (typeof store.get !== 'function') throw new TypeError('store must provide get');
  }
  const say = (entry: AuthCustomerLogEntry): void => {
    try {
      options.log?.(entry);
    } catch {
      /* a failing logger never changes an outcome */
    }
  };
  return async (event) => {
    const uid: unknown = (event as UserDeletedEvent | null | undefined)?.data?.uid;
    if (!isUserId(uid)) {
      say({ code: 'invalid_user' });
      return;
    }
    if (cancelling) {
      assertBillingClient(billing);
      const customer = await options.store.get(uid);
      if (customer !== undefined) await endBilling(billing, customer);
    }
    const removed = await remove(uid);
    say({ code: removed ? 'mapping_removed' : 'mapping_absent' });
  };
}
