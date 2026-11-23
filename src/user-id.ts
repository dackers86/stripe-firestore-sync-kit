/** The longest user id the kit accepts. Firebase allows 128 characters in a user id. */
export const MAX_USER_ID = 128;

/**
 * The one rule for a user id, used by every part of the kit: 1 to 128 of letters, digits and `_ . : @ -`, and never `.` or `..`. It is the set that is
 * safe in a Firestore document id and in Stripe metadata, so an id that passes here is accepted by checkout, the webhook handlers, the stores, the portal,
 * the payment sheets, the Auth triggers and erasure alike. An id outside it (for example one with `+`, `/` or a space) is refused where it first enters,
 * so no record is created for an id that another part would reject.
 */
export const USER_ID = /^[A-Za-z0-9_.:@-]{1,128}$/;

/** True for a string that follows the rule. Anything that is not a string, an empty string, `.` and `..` are not user ids. */
export function isUserId(value: unknown): value is string {
  return typeof value === 'string' && USER_ID.test(value) && value !== '.' && value !== '..';
}
