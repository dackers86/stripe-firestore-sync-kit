/**
 * What the payment sheet does about Checkout: a buyer must not be able to pay an open Checkout Session and the sheet's subscription for the
 * same price, or for two prices of one price group. An open session of the kit for any of these prices is expired, which Stripe
 * documents as no longer payable; a completed one means the price is bought. Whatever cannot be read or expired rejects, and the sheet then hands out nothing.
 */
import { SESSION_LOOKBACK_SECONDS } from '../checkout/one-session.js';
import type { SubscriptionSheetStripeClient } from './subscription-types.js';

/** A subscription in one of these states is no purchase any more. */
const ENDED = new Set(['canceled', 'incomplete_expired']);

export interface CloseCheckoutInput {
  readonly stripe: Pick<SubscriptionSheetStripeClient, 'checkout' | 'subscriptions'>;
  readonly customer: string;
  readonly priceId: string;
  /** The other prices of the price's group: their sessions are closed and checked too. */
  readonly groupmates?: readonly string[];
  /** Gives back the claim of a closed session when the sheet takes no trial for this price. */
  readonly release?: ((claimId: string | undefined) => Promise<void>) | undefined;
  /** True when the sheet is about to make a subscription with the price's trial: a trial of an expired session then stays claimed. */
  readonly takeTrial: boolean;
  /** The clock, in milliseconds; the sessions of the last two days are read. */
  readonly now?: () => number;
}

export type CloseCheckoutOutcome =
  | { readonly paid: true }
  | {
      readonly paid: false;
      readonly trialTaken: boolean;
      /** The id of the claim that was taken over; undefined when none was, or when it was stored without one. */
      readonly trialClaimId: string | undefined;
      /** The subscriptions of the price, as read after the sessions. */
      readonly subscriptions: readonly { readonly id: string; readonly status: string }[];
    };

export async function closeCheckout(input: CloseCheckoutInput): Promise<CloseCheckoutOutcome> {
  const { stripe, customer, priceId } = input;
  const group = [priceId, ...(input.groupmates ?? [])];
  const sessions = async () =>
    (
      await stripe.checkout.sessions.list({
        customer,
        created: { gte: Math.floor((input.now ?? Date.now)() / 1000) - SESSION_LOOKBACK_SECONDS },
      })
    ).filter(
      // a one-off order of the price carries the price id too, and is not a subscription
      (session) =>
        session.mode !== 'payment' && group.includes(session.metadata?.['kitPriceId'] ?? ''),
    );
  // The sessions are read first: a payment that completes between the two reads shows as a completed session without its subscription.
  const found = await sessions();
  const subscriptions = await stripe.subscriptions.list({ customer, price: priceId });
  for (const session of found) {
    if (session.status !== 'complete') continue;
    const status = subscriptions.find((s) => s.id === session.subscription)?.status;
    if (status !== undefined) {
      if (ENDED.has(status)) continue;
      return { paid: true };
    }
    // The list of the price does not show it: it was moved to another price since, or the list is behind.
    const read =
      typeof session.subscription === 'string'
        ? await stripe.subscriptions.retrieve(session.subscription)
        : null;
    if (
      read === null ||
      (read.priceIds.some((price) => group.includes(price)) && !ENDED.has(read.status))
    ) {
      return { paid: true };
    }
  }

  let trialTaken = false;
  let trialClaimId: string | undefined;
  for (const session of found) {
    if (session.status !== 'open') continue;
    if (input.takeTrial && session.metadata?.['trialPriceId'] !== undefined) {
      trialClaimId ??= session.metadata['trialClaimId'] || undefined;
      await stripe.checkout.sessions.update(session.id, { metadata: { trialPriceId: '' } });
      trialTaken = true;
    }
    try {
      await stripe.checkout.sessions.expire(session.id);
    } catch (error) {
      const status = (await sessions()).find((s) => s.id === session.id)?.status;
      if (status === 'complete') return { paid: true };
      if (status !== 'expired') throw error;
    }
    if (!input.takeTrial && session.metadata?.['trialPriceId'] !== undefined) {
      await input.release?.(session.metadata['trialClaimId'] || undefined).catch(() => undefined);
    }
  }
  return { paid: false, trialTaken, trialClaimId, subscriptions };
}
