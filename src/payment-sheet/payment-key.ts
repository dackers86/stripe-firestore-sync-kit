import { createHash } from 'node:crypto';

/** Two calls for the same user, price and amount inside this window share one idempotency key, so a double tap creates one payment intent. */
const WINDOW_MS = 10 * 60 * 1000;

/**
 * The key that makes two calls in one window for the same user, price and amount create one payment intent. The amount, the currency and the customer are
 * part of it, so a price that changed inside the window is a new request and never replays the old one (Stripe refuses a key sent with other parameters).
 * The user id and the price id are hashed, never sent.
 */
export function paymentIntentIdempotencyKey(input: {
  readonly uid: string;
  readonly priceId: string;
  readonly customerId: string;
  readonly amount: number;
  readonly currency: string;
  readonly nowMs: number;
  /** The intent of the same window that is already paid or canceled, so that a new one is asked for. */
  readonly after?: string;
}): string {
  const window = Math.floor(input.nowMs / WINDOW_MS);
  return `kit-pay-${createHash('sha256')
    .update(
      JSON.stringify([
        input.uid,
        input.priceId,
        input.customerId,
        input.amount,
        input.currency,
        window,
        ...(input.after === undefined ? [] : [input.after]),
      ]),
    )
    .digest('hex')}`;
}
