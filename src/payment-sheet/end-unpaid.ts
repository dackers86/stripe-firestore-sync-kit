import { answerRefusal, type clientMode } from '../mode.js';
import type { SubscriptionSheetStripeClient } from './subscription-types.js';

/**
 * Ends the user's subscriptions to the other prices of a group that wait for their first payment (`endUnpaidForAnotherPrice`). Only an
 * `incomplete` one is asked for, and only when a fresh read shows that it is this customer's and this user's, in the mode of the key, and that
 * every price on it is one of those given. `cancelUnpaid` reads the payment again and refuses when it has been started. A failed end is
 * left alone, and reported to `onFailed` (the error is never kept or thrown): the caller lists the subscriptions again and refuses while one is still there.
 */
export async function endUnpaid(options: {
  readonly subscriptions: SubscriptionSheetStripeClient['subscriptions'];
  readonly stripeMode: ReturnType<typeof clientMode>;
  readonly customerId: string;
  readonly uid: string;
  readonly prices: readonly string[];
  readonly onFailed?: (error: unknown) => void;
}): Promise<void> {
  const { subscriptions, stripeMode, customerId, uid, prices, onFailed } = options;
  const lists = await Promise.all(
    prices.map((price) => subscriptions.list({ customer: customerId, price })),
  );
  for (const { id, status } of lists.flat()) {
    if (status !== 'incomplete') continue;
    const read = await subscriptions.retrieve(id);
    if (read?.customerId !== customerId || read.firebaseUid !== uid) continue;
    if (answerRefusal(read.livemode, stripeMode) !== undefined) continue;
    if (!read.priceIds.every((price) => prices.includes(price))) continue;
    await subscriptions.cancelUnpaid?.(id).catch((error: unknown) => onFailed?.(error));
  }
}
