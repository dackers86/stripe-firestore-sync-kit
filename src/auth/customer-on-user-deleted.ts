import type { RemovableCustomerStore } from '../checkout/types.js';
import type { AuthCustomerLogEntry } from './customer-on-user-created.js';

export interface UserDeletedOptions {
  /** The user-to-customer mapping the checkout function and the user-created handler use. */
  readonly store: RemovableCustomerStore;
  /** `mapping_removed`, `mapping_absent` or `invalid_user`; fixed codes only. */
  readonly log?: (entry: AuthCustomerLogEntry) => void;
}

/** The part of a user-deleted event that the handler reads: the deleted user's id. Anything else in it is ignored. */
export interface UserDeletedEvent {
  readonly id?: string;
  readonly data?: { readonly uid?: unknown };
}

const UID = /^[^\p{C}\s]{1,128}$/u;

/**
 * The handler for a Firebase Auth user-deleted trigger: it removes the deleted user's customer mapping and nothing else. Payment, invoice,
 * subscription, entitlement and event records stay, and the Stripe customer is not touched (the kit never deletes one). A repeat delivery finds
 * no mapping and changes nothing. An event with no usable user id is skipped. A store failure rejects, so a platform that retries delivers the
 * event again, which is safe.
 *
 * Deleting many users at once with the Admin SDK (`deleteUsers`) does not fire the trigger, so those users' mappings stay until removed by hand.
 */
export function createCustomerOnUserDeleted(
  options: UserDeletedOptions,
): (event: UserDeletedEvent) => Promise<void> {
  const store = options.store as Partial<RemovableCustomerStore> | undefined;
  if (typeof store?.remove !== 'function') {
    throw new TypeError('store must provide remove');
  }
  const remove = store.remove.bind(store);
  const say = (entry: AuthCustomerLogEntry): void => {
    try {
      options.log?.(entry);
    } catch {
      /* a failing logger never changes an outcome */
    }
  };
  return async (event) => {
    const uid: unknown = (event as UserDeletedEvent | null | undefined)?.data?.uid;
    if (typeof uid !== 'string' || !UID.test(uid)) {
      say({ code: 'invalid_user' });
      return;
    }
    const removed = await remove(uid);
    say({ code: removed ? 'mapping_removed' : 'mapping_absent' });
  };
}
