import type { ErasedUserStore } from './erased-types.js';

/** True when an erased-user store was given and it says the user was erased. Without a store (`false`, or none where it is optional) no user counts as erased. */
export async function isErased(
  store: ErasedUserStore | false | undefined,
  uid: string,
): Promise<boolean> {
  if (store === undefined || store === false) return false;
  return store.isErased(uid);
}

/**
 * For the parts that write records from Stripe data: the choice must be made. Throws a TypeError unless `erased` is a store that can be asked, or `false`,
 * so that leaving the option out cannot silently let the records of an erased user come back.
 */
export function assertErasedChoice(value: unknown): void {
  if (value === false) return;
  if (typeof (value as Partial<ErasedUserStore> | null | undefined)?.isErased !== 'function') {
    throw new TypeError(
      'erased is required: pass the erased-user store that createUserErasure writes to, or false to let events write the records of an erased user again',
    );
  }
}

/** Throws a TypeError for an `erased` option that is neither left out, `false` (no store, on purpose) nor a store that can be asked, so a function never runs without the check it was given. */
export function assertErasedStore(value: unknown): void {
  const store = value as Partial<ErasedUserStore> | null | undefined;
  if (value !== undefined && value !== false && typeof store?.isErased !== 'function') {
    throw new TypeError('erased must provide isErased');
  }
}

/**
 * Every part of the kit that writes a record for a user from Stripe data, and so takes the erased-user store (the option `erased`). A test keeps this list
 * equal to the source files that skip an event for lack of a user id, so a handler added without the check fails a test; the erasure guide names each.
 */
export const ERASED_AWARE = [
  'createPaymentHandlers',
  'createInvoiceHandlers',
  'createSessionHandlers',
  'createCustomerRecordHandlers',
  'createEntitlementHandlers',
  'createFlagHandlers',
  'createSubscriptionHandlers',
] as const;
