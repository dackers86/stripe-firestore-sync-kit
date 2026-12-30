import { errorClassOf, errorCodeEntry } from './webhook/gone.js';

/**
 * Whether a failed Stripe call is one that trying again cannot fix: the key is revoked or lacks the permission, or Stripe refused the request itself, for
 * example because the portal has no configuration. A rate limit, a lost connection, an outage and a lock timeout can pass by waiting, and so can a
 * missing object (`resource_missing`), which another call may have just made; those are not rejected.
 */
export function isRejectedByStripe(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const e = error as { statusCode?: unknown; code?: unknown; raw?: { code?: unknown } };
  const code = e.code ?? e.raw?.code;
  if (code === 'lock_timeout' || code === 'resource_missing') return false;
  return e.statusCode === 400 || e.statusCode === 401 || e.statusCode === 403;
}

/**
 * Whether a failed create call is known to have made nothing: Stripe rejected the request, or an object it names is missing. After any other failure
 * Stripe may have made the object.
 */
export function madeNothing(error: unknown): boolean {
  if (isRejectedByStripe(error)) return true;
  if (typeof error !== 'object' || error === null) return false;
  const e = error as { statusCode?: unknown; code?: unknown; raw?: { code?: unknown } };
  return (
    (e.code ?? e.raw?.code) === 'resource_missing' && (e.statusCode === 400 || e.statusCode === 404)
  );
}

/**
 * Whether Stripe refused a request because its idempotency key was used before with other parameters (a 400 `idempotency_error`). Nothing else
 * counts: a lost connection, a rate limit or a key that is still in use by a running request are not this.
 */
export function isIdempotencyConflict(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const e = error as { statusCode?: unknown; type?: unknown; raw?: { type?: unknown } };
  return (
    e.statusCode === 400 &&
    (e.type === 'StripeIdempotencyError' || e.raw?.type === 'idempotency_error')
  );
}

/** The log fields for a failed call: the class of the error and its code, both only when they are short plain tokens, never the message. */
export function faultEntry(error: unknown): { errorClass: string; errorCode?: string } {
  return { errorClass: errorClassOf(error), ...errorCodeEntry(error) };
}
