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
