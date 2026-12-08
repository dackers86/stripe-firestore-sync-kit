/**
 * The record of an event in the queued flow. Like `EventRecord` it holds identifiers and a status, never the event body. `queued` means the
 * delivery was accepted and a job was (or must be) enqueued but the handler has not finished yet.
 */
export interface LedgerRecord {
  readonly id: string;
  readonly type: string;
  /** ISO 8601 time the delivery was received. */
  readonly receivedAt: string;
  /** ISO 8601 time after which a time-to-live policy may delete the record. */
  readonly expiresAt: string;
}

export type LedgerOutcome = 'queued' | 'applied' | 'skipped';

/**
 * Where the queued flow keeps one record per event, in two steps: the endpoint `reserve`s the record when it accepts a delivery, and the worker
 * `complete`s it when the handler has run. A failed run leaves the record `queued`, so the queue's retry runs the handler again and no second
 * record is ever made.
 */
export interface EventLedger {
  /** Records the event as `queued` unless it is already recorded: `new` for the first delivery, else `known` with the outcome it has now. */
  reserve(
    record: LedgerRecord,
  ): Promise<
    { readonly status: 'new' } | { readonly status: 'known'; readonly outcome: LedgerOutcome }
  >;
  /** The outcome of a recorded event, or undefined when there is no record (never reserved, or deleted after `expiresAt`). */
  status(id: string): Promise<LedgerOutcome | undefined>;
  /**
   * Moves a `queued` record to `applied` or `skipped` (with the skip code of a handler that gave one). Resolves `completed`, `already_done` when the
   * record was no longer queued (a second worker got there first), or `unknown` when there is no record.
   */
  complete(
    id: string,
    outcome: 'applied' | 'skipped',
    skipCode?: string,
  ): Promise<'completed' | 'already_done' | 'unknown'>;
}

/** A record that is still `queued`, as the replay reads it: identifiers and the time it was received. */
export interface QueuedLedgerRecord {
  readonly id: string;
  readonly type: string;
  /** ISO 8601 time the delivery was received. */
  readonly receivedAt: string;
}

/** A ledger that can list the records still `queued`, for `createQueuedEventReplay`. Both ledgers of the kit can. */
export interface QueuedRecordFinder {
  /** Up to `limit` records still `queued` that were received before `before` (ISO 8601), oldest first. */
  findQueued(before: string, limit: number): Promise<readonly QueuedLedgerRecord[]>;
}
