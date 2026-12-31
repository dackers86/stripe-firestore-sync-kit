import { createHash } from 'node:crypto';
import type { SubscriptionSheetAddress } from './subscription-types.js';

/** Two calls for the same user and price inside this window share one idempotency key, so a double tap creates one subscription. */
const WINDOW_MS = 10 * 60 * 1000;

const ADDRESS_FIELDS = ['line1', 'line2', 'city', 'state', 'postal_code', 'country'] as const;

/** A hash of the addresses Stripe Tax can read on a customer, so that the key can follow them without holding them. Never log it. */
export function taxAddressHash(customer: {
  readonly address?: SubscriptionSheetAddress | null;
  readonly shippingAddress?: SubscriptionSheetAddress | null;
}): string {
  const fields = (address: SubscriptionSheetAddress | null | undefined) =>
    ADDRESS_FIELDS.map((field) => address?.[field] ?? null);
  return createHash('sha256')
    .update(JSON.stringify([fields(customer.address), fields(customer.shippingAddress)]))
    .digest('hex');
}

/**
 * The key that makes two calls in one window for the same user and price create one subscription. It also depends on the ids of the subscriptions the
 * customer already has for the price, so a new subscription after a cancel is a new request and never replays the old one, and on whether the trial
 * was granted, so a request without the trial never reuses the key of one with it (Stripe refuses a key sent with different parameters), and on the
 * customer, so a customer that replaced a deleted one never reuses the old one's key. With automatic tax on the key differs from the one without it, for the same reason, and follows
 * the customer's address: Stripe saves the refusal of a customer without a taxable address under the key, so a changed address needs a new one. With it off the
 * key is unchanged.
 */
export function subscriptionIdempotencyKey(
  uid: string,
  priceId: string,
  nowMs: number,
  existingIds: readonly string[] = [],
  trialGranted = false,
  customerId = '',
  automaticTax = false,
  taxAddress?: string,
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
        ...(automaticTax ? [true, ...(taxAddress === undefined ? [] : [taxAddress])] : []),
      ]),
    )
    .digest('hex')}`;
}
