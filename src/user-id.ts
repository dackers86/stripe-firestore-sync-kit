/** The longest user id the kit accepts. Firebase allows 128 characters in a user id. */
export const MAX_USER_ID = 128;

const CONTROL = /\p{C}/u;
/** Firestore reserves ids of this shape. */
const RESERVED = /^__.*__$/;

/**
 * The shape that every user id must have to be used at all: 1 to 128 characters and no control or other invisible characters (Unicode category C).
 * Firebase accepts any such string as a user id from a custom token (for example `auth0|123`), so this is all that erasure asks of an id that was
 * stored under an older rule.
 */
export function isErasableUserId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 1 &&
    value.length <= MAX_USER_ID &&
    !CONTROL.test(value)
  );
}

/**
 * The one rule for a user id, used by every part of the kit: the shape above, and also an id that is valid in a Firestore document id, because the
 * kit uses the user id as one in places. So `/` is refused (it separates path parts), and so are `.`, `..` and ids of the form `__name__`, which Firestore
 * reserves. Everything else is accepted: letters, digits, `|`, `+`, `@`, spaces and other characters, as identity providers produce them (Stripe keeps all of them in metadata). An id outside
 * the rule is refused where it first enters, so no record is created for an id that another part would reject.
 */
export function isUserId(value: unknown): value is string {
  return (
    isErasableUserId(value) &&
    !value.includes('/') &&
    value !== '.' &&
    value !== '..' &&
    !RESERVED.test(value)
  );
}
