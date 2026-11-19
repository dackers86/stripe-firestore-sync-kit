import type { WriteResult } from './types.js';

/**
 * The one rule that keeps stored state in order. Each write carries the time its subscription was fetched from Stripe.
 * - A fetch that started earlier than the stored one is older state and does not overwrite it.
 * - A canceled subscription stays canceled: Stripe never revives one (a new subscription is created instead), so a stale
 *   fetch that still shows another status cannot undo a cancellation.
 * The same fetch time writes again, so repeating the same work leaves the same state.
 */
export function decideWrite(
  stored: { readonly status: string; readonly syncedAtMs: number } | undefined,
  incoming: { readonly status: string },
  fetchedAtMs: number,
): WriteResult {
  if (stored === undefined) return 'written';
  if (stored.status === 'canceled' && incoming.status !== 'canceled') return 'skipped_terminal';
  if (stored.syncedAtMs > fetchedAtMs) return 'skipped_older';
  return 'written';
}
