import { createHash } from 'node:crypto';

/** Two calls for the same user and price inside this window share one idempotency key, so a double tap creates one subscription. */
const WINDOW_MS = 10 * 60 * 1000;

/**
 * The key that makes two calls in one window for the same user and price create one subscription. It also depends on the ids of the subscriptions the
 * customer already has for the price, so a new subscription after a cancel is a new request and never replays the old one, and on whether the trial
 * was granted, so a request without the trial never reuses the key of one with it (Stripe refuses a key sent with different parameters), and on the
 * customer, so a customer that replaced a deleted one never reuses the old one's key. With automatic tax on the key differs from the one without it, for the same reason; with it off the key is unchanged.
 */
export function subscriptionIdempotencyKey(
  uid: string,
  priceId: string,
  nowMs: number,
  existingIds: readonly string[] = [],
  trialGranted = false,
  customerId = '',
  automaticTax = false,
): string {
  const window = Math.floor(nowMs / WINDOW_MS);
  return `kit-sub-${createHash('sha256')
    .update(
      JSON.stringify([
        uid,
        priceId,
        window,
        [...existingIds].sort(),
        trialGranted,
        customerId,
        ...(automaticTax ? [true] : []),
      ]),
    )
    .digest('hex')}`;
}
