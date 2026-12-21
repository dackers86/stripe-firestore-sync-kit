import { checkedCustomerMetadata, type CustomerMetadata } from '../customers/extra-metadata.js';
import { ensureCustomer } from '../checkout/create-session.js';
import type { CustomerStore, StripeClient } from '../checkout/types.js';
import { isUserId } from '../user-id.js';
import type { ErasedUserStore } from '../erasure/erased-types.js';

/** A log line: a fixed code and nothing else, never a user id, email, customer id or error message. */
export interface AuthCustomerLogEntry {
  /** `customer_created`, `customer_exists`, `invalid_user` or `upstream_error`. */
  readonly code: string;
}

export interface AuthCustomerOptions {
  /** Only `customers.create` is used; the client from `createStripeClient` works in the mode of its key. */
  readonly stripe: Pick<StripeClient, 'customers'>;
  /** The user-to-customer mapping the checkout function uses, so both read and write the same one. */
  readonly store: CustomerStore;
  /** Optional. Metadata added to each customer the kit creates, beside `firebaseUid`; give every function that creates customers the same value. */
  readonly customerMetadata?: CustomerMetadata;
  /**
   * Optional. The erased-user store (see `createUserErasure`). A user created with the id of an erased user is a new person: the mark of that id is cleared
   * before the customer is made, so their events are not skipped as `user_erased`. A failure rejects, so the event can be delivered again.
   */
  readonly erased?: ErasedUserStore | false;
  readonly log?: (entry: AuthCustomerLogEntry) => void;
}

/** The part of a user-created event that the trigger reads: the user record's id. Anything else in it is ignored and never sent to Stripe. */
export interface UserCreatedEvent {
  readonly id?: string;
  readonly data?: { readonly uid?: unknown };
}

/**
 * The handler for a Firebase Auth user-created trigger: it makes sure the new user has a Stripe customer and a stored mapping, so the first
 * checkout finds them. It shares `ensureCustomer` with the checkout function, so both ask Stripe for the same customer under the same
 * idempotency key (a hash of the user id) and record the same mapping, the first writer winning. A repeat delivery, or another event for the
 * same user, finds the mapping and calls Stripe not at all. From the event only the user id reaches Stripe, in the customer's metadata (beside
 * `customerMetadata`, if set): no email and no name.
 *
 * The trigger is in Preview and is delivered at least once; an event is not sent when a user first signs in with a custom token, and by default an
 * invocation that fails is not retried. None of that matters for correctness: the checkout function still creates the customer on first use.
 * A failure rejects with a new error that says only `customer creation failed` (nothing of the Stripe or store error goes with it), so a platform that
 * retries delivers the event again, and the retry is safe. An event with no usable user id is skipped.
 */
export function createCustomerOnUserCreated(
  options: AuthCustomerOptions,
): (event: UserCreatedEvent) => Promise<void> {
  const stripe = options.stripe as { customers?: { create?: unknown } } | undefined;
  if (typeof stripe?.customers?.create !== 'function') {
    throw new TypeError('stripe must provide customers.create');
  }
  const store = options.store as Partial<CustomerStore> | undefined;
  if (typeof store?.get !== 'function' || typeof store.putIfAbsent !== 'function') {
    throw new TypeError('store must provide get and putIfAbsent');
  }
  const marks =
    options.erased === false ? undefined : (options.erased as Partial<ErasedUserStore> | undefined);
  if (
    marks !== undefined &&
    typeof (marks as Partial<ErasedUserStore> | null)?.clear !== 'function'
  ) {
    throw new TypeError('erased must provide clear');
  }
  const customerMetadata = checkedCustomerMetadata(options.customerMetadata);
  const say = (entry: AuthCustomerLogEntry): void => {
    try {
      options.log?.(entry);
    } catch {
      /* a failing logger never changes an outcome */
    }
  };
  return async (event) => {
    const uid: unknown = (event as UserCreatedEvent | null | undefined)?.data?.uid;
    if (!isUserId(uid)) {
      say({ code: 'invalid_user' });
      return;
    }
    await marks?.clear?.(uid);
    try {
      const { created } = await ensureCustomer(
        {
          stripe: options.stripe,
          store: options.store,
          ...(customerMetadata === undefined ? {} : { customerMetadata }),
        },
        uid,
      );
      say({ code: created ? 'customer_created' : 'customer_exists' });
    } catch {
      say({ code: 'upstream_error' });
      // A new error with a fixed message and no cause: the platform logs what is thrown, and a Stripe error carries details that do not belong there.
      throw new Error('customer creation failed');
    }
  };
}
