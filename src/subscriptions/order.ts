import type { WriteResult } from './types.js';

/** The revision of a record that does not exist. */
export const NO_RECORD = 'absent';

/**
 * The revision of a stored record: the mark its last write gave it together with its fetch time, so that a write that set no mark, made by an
 * earlier version of the kit, changes it too. Compared only for equality.
 */
export function revisionOf(mark: unknown, syncedAtMs: number): string {
  return `${typeof mark === 'string' ? mark : ''}@${String(syncedAtMs)}`;
}

/**
 * The one rule that keeps stored state in order, without comparing clocks. A writer reads the record's revision, then fetches the subscription
 * from Stripe, then writes.
 * - A write is accepted when the record still has the revision read before the fetch. So its fetch began after the write it replaces. Else the
 *   answer is `conflict`, and the writer starts over with a new fetch.
 * - A canceled subscription stays canceled: Stripe never revives one (a new subscription is created instead). A canceled state replaces a
 *   record that is not canceled whatever its revision; between two canceled states the revision decides.
 */
export function decideWrite(
  stored: { readonly status: string; readonly revision: string } | undefined,
  incoming: { readonly status: string },
  expected: string,
): WriteResult {
  if (stored?.status === 'canceled' && incoming.status !== 'canceled') return 'skipped_terminal';
  if (stored !== undefined && stored.status !== 'canceled' && incoming.status === 'canceled') {
    return 'written';
  }
  return (stored?.revision ?? NO_RECORD) === expected ? 'written' : 'conflict';
}
