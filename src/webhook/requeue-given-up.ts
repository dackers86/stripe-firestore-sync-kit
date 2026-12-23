import type { GivenUpRecordStore } from './ledger.js';

/** What `requeueGivenUpEvents` did. */
export interface RequeueGivenUpResult {
  /** Given-up records found, oldest first, at most `maxEvents`. */
  readonly found: number;
  /** Records whose counts were cleared, so the next run of the replay takes them as new. */
  readonly requeued: number;
  /** Records that were no longer given up or `queued` when this call reached them; left as they are. */
  readonly skipped: number;
}

/**
 * Puts the records the replay gave up back in the replay, in bulk: it clears the counts on up to `maxEvents` of them (default 100, 1 to 1000), oldest first. It
 * puts nothing on the queue itself; the next run of the replay does that, with the spacing a new record gets. Call it from trusted server code after the cause is
 * fixed. Stripe keeps events for 30 days, so a record older than that is then counted as unavailable by the replay. To only list them, call `findGivenUp` on the ledger.
 */
export async function requeueGivenUpEvents(
  ledger: GivenUpRecordStore,
  options: { readonly maxEvents?: number } = {},
): Promise<RequeueGivenUpResult> {
  const maxEvents = options.maxEvents ?? 100;
  if (!Number.isInteger(maxEvents) || maxEvents < 1 || maxEvents > 1000)
    throw new RangeError('maxEvents must be a whole number from 1 to 1000');
  const records = await ledger.findGivenUp(maxEvents);
  let requeued = 0;
  for (const record of records) {
    if ((await ledger.requeueGivenUp(record.id)) === 'requeued') requeued += 1;
  }
  return { found: records.length, requeued, skipped: records.length - requeued };
}
