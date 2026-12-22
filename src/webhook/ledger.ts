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
  /** How many times the replay has put this event on the queue again (0 or absent when it never has). */
  readonly replayAttempts?: number;
}

/** How many failed replays a `queued` record takes before the listing leaves it out, so it stops taking a place in each run. */
export const REPLAY_FAILURE_LIMIT = 5;

/**
 * How many times the replay puts a record's event back on the queue. A record still `queued` after that many replays is one whose handler keeps failing: the
 * next run gives it up (it stays `queued`, is logged once as `replay_given_up` and is no longer listed), so it cannot hold back newer records.
 */
export const REPLAY_ATTEMPT_LIMIT = 5;

/** A ledger that can list the records still `queued`, for `createQueuedEventReplay`. Both ledgers of the kit can. */
export interface QueuedRecordFinder {
  /**
   * Up to `limit` records still `queued` that were received before `before` (ISO 8601), oldest first. A record that has failed
   * `REPLAY_FAILURE_LIMIT` replays is left out, and so is a record given up after `REPLAY_ATTEMPT_LIMIT` queued replays; it stays `queued`. A record that has used all its
   * attempts is still listed once, so the replay can give it up.
   */
  findQueued(before: string, limit: number): Promise<readonly QueuedLedgerRecord[]>;
}

/** What `recordReplayFailure` did: counted the failure, or found no queued record to count it on. */
export type ReplayFailureResult =
  | { readonly status: 'recorded'; readonly failures: number }
  | { readonly status: 'already_done' }
  | { readonly status: 'unknown' };

/**
 * A ledger that can count the failed replays of a record. Both ledgers of the kit can; `createQueuedEventReplay` uses it when the ledger has it and
 * otherwise never gives a record up.
 */
export interface ReplayFailureRecorder {
  /**
   * Counts one failed replay on a record still `queued` (`replayFailures`) and keeps what it failed with (`replayLastError`): an error class or a fixed
   * code, never message text, an id or a payload (anything else is kept as `unknown`). The record stays `queued`.
   */
  recordReplayFailure(id: string, lastError: string): Promise<ReplayFailureResult>;
}

/** What `recordReplayAttempt` did: counted the attempt, or found no queued record to count it on. */
export type ReplayAttemptResult =
  | { readonly status: 'recorded'; readonly attempts: number }
  | { readonly status: 'already_done' }
  | { readonly status: 'unknown' };

/** A ledger that can count the replays queued for a record. Both ledgers of the kit can; `createQueuedEventReplay` never gives a record up for its attempts when the ledger cannot. */
export interface ReplayAttemptRecorder {
  /** Counts one more replay queued for a record still `queued` (`replayAttempts`). The record stays `queued`. */
  recordReplayAttempt(id: string): Promise<ReplayAttemptResult>;
}

const LAST_ERROR = /^[A-Za-z][A-Za-z0-9_.-]{0,59}$/;

/** The last error a record keeps: the given class or code when it is a short plain token, else `unknown`. */
export function plainLastError(value: string): string {
  return LAST_ERROR.test(value) ? value : 'unknown';
}
