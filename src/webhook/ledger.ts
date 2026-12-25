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
  /** ISO 8601 time of the last replay put on the queue, when the ledger kept it. */
  readonly replayLastAt?: string;
  /** ISO 8601 time the worker last found its handler waiting (`EventWaitError`), when the ledger kept it. */
  readonly replayWaitingAt?: string;
}

/**
 * Whether the record is waiting: the last run of its handler waited (`EventWaitError`) rather than failed. A later replay that fails for another reason makes
 * it a failing record again, because the replay's time is then newer than the wait.
 */
export function isWaiting(record: QueuedLedgerRecord): boolean {
  if (record.replayWaitingAt === undefined) return false;
  const waiting = Date.parse(record.replayWaitingAt);
  if (Number.isNaN(waiting)) return false;
  const replayed = record.replayLastAt === undefined ? Number.NaN : Date.parse(record.replayLastAt);
  return Number.isNaN(replayed) || waiting >= replayed;
}

/**
 * The order in which `findQueued` lists records: those that are not waiting first, oldest first, then the waiting ones, the one replayed longest ago first (and
 * those never replayed before them). A waiting record is replayed every hour, so in the order of age alone a few more waiting records than a run has places
 * for would be listed in every run and keep every newer record out of it.
 */
export function replayOrder(a: QueuedLedgerRecord, b: QueuedLedgerRecord): number {
  const aWaiting = isWaiting(a);
  const bWaiting = isWaiting(b);
  if (aWaiting !== bWaiting) return aWaiting ? 1 : -1;
  if (aWaiting) {
    const byLast = (a.replayLastAt ?? '').localeCompare(b.replayLastAt ?? '');
    if (byLast !== 0) return byLast;
  }
  return a.receivedAt.localeCompare(b.receivedAt) || a.id.localeCompare(b.id);
}

/** How many failed replays a `queued` record takes before the listing leaves it out, so it stops taking a place in each run. */
export const REPLAY_FAILURE_LIMIT = 5;

/**
 * How many times the replay puts a record's event back on the queue. A record still `queued` after that many replays is one whose handler keeps failing: the
 * next run gives it up (it stays `queued`, is logged once as `replay_given_up` and is no longer listed), so it cannot hold back newer records.
 */
export const REPLAY_ATTEMPT_LIMIT = 5;

/**
 * The hours the replay waits after a replay of a record before it replays that record again, by how many replays it has had: 1 hour after the first, 2 after the
 * second, then 4, 8 and 24. A fault that lasts a few hours cannot use up the attempts of a record, however often the replay runs. The record is given up at the
 * first run that is due after the fifth replay, so about 39 hours after the first replay (1 + 2 + 4 + 8 + 24 hours, plus the time to the next run).
 */
export const REPLAY_SPACING_HOURS: readonly number[] = [1, 2, 4, 8, 24];

/** How many of the oldest held records a run replays (once a day each); the rest of the listed held records are left for the next day. */
export const REPLAY_HOLD_PROBES = 3;

const HOUR_MS = 3_600_000;

/**
 * Whether a record that has had `attempts` replays, the last at `lastAt` (ISO 8601), is due for another at `nowMs`. A record that has had none, or has no time
 * on it (one written before the time was kept), is always due.
 */
export function isReplayDue(attempts: number, lastAt: string | undefined, nowMs: number): boolean {
  if (lastAt === undefined) return true;
  const last = Date.parse(lastAt);
  if (Number.isNaN(last)) return true;
  // a record with a time but no counted replay is a waiting one (its replays are timed, not counted): replay it once an hour
  const hours =
    REPLAY_SPACING_HOURS[Math.max(1, Math.min(attempts, REPLAY_SPACING_HOURS.length)) - 1] ?? 24;
  return nowMs - last >= hours * HOUR_MS;
}

/** A ledger that can list the records still `queued`, for `createQueuedEventReplay`. Both ledgers of the kit can. */
export interface QueuedRecordFinder {
  /**
   * Up to `limit` records still `queued` that were received before `before` (ISO 8601), oldest first; waiting records (`isWaiting`) come after the others, the one replayed longest ago first. A record that has failed
   * `REPLAY_FAILURE_LIMIT` replays is left out, and so is a record given up after `REPLAY_ATTEMPT_LIMIT` queued replays; it stays `queued`. A record that has used all its
   * attempts is still listed once, so the replay can give it up. With `nowMs`, a record whose last replay is more recent than `REPLAY_SPACING_HOURS` allows
   * is left out too; it stays `queued` and is listed again when it is due.
   */
  findQueued(before: string, limit: number, nowMs?: number): Promise<readonly QueuedLedgerRecord[]>;
}

/** A record the replay gave up: still `queued`, but no longer listed. */
export interface GivenUpLedgerRecord {
  readonly id: string;
  readonly type: string;
  readonly receivedAt: string;
  /** Failed replays counted on the record (`replayFailures`). */
  readonly replayFailures: number;
  /** Replays put on the queue (`replayAttempts`). */
  readonly replayAttempts: number;
  /** What the last failed replay failed with: an error class or a fixed code. */
  readonly replayLastError?: string;
}

/** What `requeueGivenUp` did to one record. */
export type RequeueGivenUpResult = 'requeued' | 'not_given_up' | 'unknown';

/**
 * A ledger that can list the records the replay gave up and put them back in the replay. Both ledgers of the kit can. Use it after the cause is fixed.
 */
export interface GivenUpRecordStore {
  /** Up to `limit` records still `queued` that the replay gave up, oldest first. */
  findGivenUp(limit: number): Promise<readonly GivenUpLedgerRecord[]>;
  /**
   * Clears the counts of one given-up record (`replayFailures`, `replayAttempts`, the time of the last replay and `replayLastError`), so the next run replays it as
   * new. A record that is not given up, or is no longer `queued`, is left as it is.
   */
  requeueGivenUp(id: string): Promise<RequeueGivenUpResult>;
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
  /** Counts one more replay queued for a record still `queued` (`replayAttempts`) and, with `at` (ISO 8601), the time of it (`replayLastAt`). The record stays `queued`. */
  recordReplayAttempt(id: string, at?: string): Promise<ReplayAttemptResult>;
  /**
   * Keeps the time of a replay of a record at the limit without counting it (`replayLastAt`), so the record is not listed again for `REPLAY_SPACING_HOURS` and is not given
   * up by it. The record stays `queued`. A ledger without it makes `createQueuedEventReplay` leave held records alone.
   */
  recordReplayHold?(id: string, at: string): Promise<ReplayAttemptResult>;
}

/** A ledger that can mark a record as waiting. Both ledgers of the kit can; the worker uses it when the ledger has it. */
export interface ReplayWaitRecorder {
  /**
   * Marks a record still `queued` as waiting (`replayWaitingAt`) when its handler threw `EventWaitError`. The replay then puts the event on the queue again without
   * counting the replay (`recordReplayHold`), so waiting does not use up `REPLAY_ATTEMPT_LIMIT`. The record stays `queued`.
   */
  recordReplayWait(id: string, at: string): Promise<ReplayAttemptResult>;
}

/** Whether a record's replays have reached the limit: it is held while a fault lasts, given up when the run finds few of them, and listed and requeued as given up either way. */
export function hasUsedReplays(attempts: number): boolean {
  return attempts >= REPLAY_ATTEMPT_LIMIT;
}

const LAST_ERROR = /^[A-Za-z][A-Za-z0-9_.-]{0,59}$/;

/** The last error a record keeps: the given class or code when it is a short plain token, else `unknown`. */
export function plainLastError(value: string): string {
  return LAST_ERROR.test(value) ? value : 'unknown';
}
