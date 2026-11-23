import { createHash } from 'node:crypto';

/** Two calls for the same user and price inside this window share one idempotency key, so a double tap creates one subscription. */
const WINDOW_MS = 10 * 60 * 1000;

/**
 * The key that makes two calls in one window for the same user and price create one subscription. It also depends on the ids of the subscriptions the
 * customer already has for the price, so a new subscription after a cancel is a new request and never replays the old one.
 */
export function subscriptionIdempotencyKey(
  uid: string,
  priceId: string,
  nowMs: number,
  existingIds: readonly string[] = [],
): string {
  const window = Math.floor(nowMs / WINDOW_MS);
  return `kit-sub-${createHash('sha256')
    .update(JSON.stringify([uid, priceId, window, [...existingIds].sort()]))
    .digest('hex')}`;
}
