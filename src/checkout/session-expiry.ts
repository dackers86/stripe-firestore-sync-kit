export const MIN_LIFETIME_MINUTES = 30;
export const MAX_LIFETIME_MINUTES = 1440;
/** Stripe needs `expires_at` 30 minutes to 24 hours after the session is made: a few seconds of margin keep the two limits safe. */
const LIFETIME_MARGIN_SECONDS = 30;

/** The `expires_at` of a session made now, in whole seconds, for a lifetime in minutes. */
export function sessionExpiry(nowMs: number, minutes: number): number {
  const seconds = Math.min(
    Math.max(minutes * 60, MIN_LIFETIME_MINUTES * 60 + LIFETIME_MARGIN_SECONDS),
    MAX_LIFETIME_MINUTES * 60 - LIFETIME_MARGIN_SECONDS,
  );
  return Math.floor(nowMs / 1000) + seconds;
}

/**
 * The `expires_at` of a session made under an idempotency key that holds for one window: the same for every second of the window, so that a
 * second call with the same key sends the same body. It counts from the end of the window, so the session lives at least `minutes` and up to one window longer
 * (with the margin of the two limits of Stripe kept at every second of the window; a setting near 24 hours is held under that limit, so it
 * can be up to about one window shorter).
 */
export function windowedSessionExpiry(nowMs: number, minutes: number, windowMs: number): number {
  const windowSeconds = windowMs / 1000;
  const seconds = Math.min(
    Math.max(minutes * 60, MIN_LIFETIME_MINUTES * 60 + LIFETIME_MARGIN_SECONDS),
    MAX_LIFETIME_MINUTES * 60 - LIFETIME_MARGIN_SECONDS - windowSeconds,
  );
  return Math.floor(nowMs / windowMs) * windowSeconds + windowSeconds + seconds;
}
