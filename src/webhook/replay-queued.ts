import { parseEventFields, type LogEntry } from './handler.js';
import { errorClassOf, errorCodeEntry, isObjectGone } from './gone.js';
import {
  REPLAY_ATTEMPT_LIMIT,
  REPLAY_FAILURE_LIMIT,
  REPLAY_HOLD_PROBES,
  isWaiting,
  type EventLedger,
  type QueuedRecordFinder,
  type ReplayAttemptRecorder,
  type ReplayFailureRecorder,
} from './ledger.js';
import type { EventQueue } from './queue.js';
import { clientMode } from '../mode.js';
import type { StripeKeyMode } from '../api-key.js';

/** The one Stripe call the replay makes: any client with `retrieve`, such as the one `createStripeEventsApi` makes. Its `mode` is the key's. */
export interface EventRetrieveApi {
  retrieve(id: string): Promise<Record<string, unknown>>;
  /** The mode of the key; a source that names none counts as test. */
  readonly mode?: StripeKeyMode;
}

export interface QueuedEventReplayOptions {
  /**
   * The ledger of the queued endpoint. Both ledgers of the kit can list their queued records and count failed and queued replays; a ledger that cannot count them
   * never gives a record up.
   */
  readonly ledger: EventLedger &
    QueuedRecordFinder &
    Partial<ReplayFailureRecorder> &
    Partial<ReplayAttemptRecorder>;
  /** The queue the endpoint puts jobs on. */
  readonly queue: EventQueue;
  /** Fetches an event from Stripe by its id, with the key of the worker's handlers. */
  readonly events: EventRetrieveApi;
  /** A record is replayed only once it has been `queued` this long, so a job the queue still retries is left alone. 1 to 43200, default 60. */
  readonly minAgeMinutes?: number;
  /** The most records one run replays (default 100, 1 to 1000), oldest first. Later runs take the rest. Raise it to clear a large backlog faster. */
  readonly maxEvents?: number;
  readonly now?: () => number;
  readonly log?: (entry: LogEntry) => void;
}

/** What one run of the replay came to. */
export interface QueuedEventReplayResult {
  /** Records still `queued` and old enough. */
  readonly found: number;
  /** Events put on the queue again. */
  readonly enqueued: number;
  /** Records that a worker finished after they were listed; left alone. */
  readonly finished: number;
  /** Events Stripe no longer has (it keeps them for 30 days). The record stays `queued`. */
  readonly unavailable: number;
  /** Events in another mode than the events client's, or whose id or type is not the record's. The record stays `queued`. */
  readonly refused: number;
  /** Records whose fetch or enqueue failed; the next run tries them again. */
  readonly failed: number;
  /**
   * Records given up in this run: their failure was their `REPLAY_FAILURE_LIMIT`th, or they were still `queued` after `REPLAY_ATTEMPT_LIMIT` replays put them on
   * the queue (their handler keeps failing). They stay `queued` and later runs leave them out.
   */
  readonly givenUp: number;
  /** Records at the replay limit that this run did not give up because most of the listed records were at it (logged once as `replay_give_up_held`). The oldest few are replayed (counted in `enqueued`). */
  readonly held: number;
}

const MINUTE_MS = 60_000;

/** Fewer records than this at the limit are always given up: a few records that keep failing are likely to be bad, not a fault of the worker. */
export const REPLAY_HOLD_MINIMUM = 5;

function requireMethods(value: unknown, names: readonly string[], what: string): void {
  for (const name of names) {
    if (typeof (value as Record<string, unknown> | undefined)?.[name] !== 'function') {
      throw new TypeError(`${what} must provide ${names.join(' and ')}`);
    }
  }
}

function wholeNumber(value: number, min: number, max: number, name: string): number {
  if (!Number.isInteger(value) || value < min || value > max)
    throw new RangeError(`${name} must be a whole number from ${String(min)} to ${String(max)}`);
  return value;
}

/**
 * Builds a job that replays events of the queued flow whose record stays `queued`, for example after the task queue used up its retries
 * and dropped the job. The ledger keeps no event body, so each event is fetched again from Stripe by its id and must be of the mode of the
 * events client, with the id and type of the record. It is then put on the queue again with the time it was first received, the same job the
 * endpoint enqueues, and the worker runs it and completes the record. A record that a worker finished meanwhile is left alone, and the worker
 * itself skips an event that is already finished, so a run that overlaps a retry, or two runs, record nothing twice. A replay that cannot succeed by waiting (Stripe no
 * longer has the event, or returns another id or type) is counted on
 * the record; a failed fetch or enqueue, or an event of another mode, is not, as a later run may well succeed. After `REPLAY_FAILURE_LIMIT` of them the ledger no longer lists the record, so it stops taking a place in each run. Each event put on the queue is counted on the record too: one still `queued`
 * after `REPLAY_ATTEMPT_LIMIT` replays is given up by the first run that finds it due, which logs `replay_given_up` once and puts nothing on the queue. A record is due again only `REPLAY_SPACING_HOURS` after its last replay (1, 2, 4, 8, then 24 hours), so an hourly schedule does not use its replays up in five runs. When at least `REPLAY_HOLD_MINIMUM` (5) records are at the limit and they are most of the records a run lists that are not waiting, or at least 5 other listed records were replayed and are still `queued`, the run gives none up and logs `replay_give_up_held` once. It replays the oldest `REPLAY_HOLD_PROBES` (3) of them without counting the replay, and marks the others as seen, so each held record comes back after a day and held records do not fill every place of a run. Run it on a schedule.
 */
export function createQueuedEventReplay(
  options: QueuedEventReplayOptions,
): () => Promise<QueuedEventReplayResult> {
  requireMethods(options.ledger, ['status', 'findQueued'], 'ledger');
  requireMethods(options.queue, ['enqueue'], 'queue');
  requireMethods(options.events, ['retrieve'], 'events');
  const minAgeMs = wholeNumber(options.minAgeMinutes ?? 60, 1, 43_200, 'minAgeMinutes') * MINUTE_MS;
  const maxEvents = wholeNumber(options.maxEvents ?? 100, 1, 1000, 'maxEvents');
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => undefined);
  const mode = clientMode(options.events);

  return async () => {
    const before = new Date(now() - minAgeMs).toISOString();
    const nowMs = now();
    const records = await options.ledger.findQueued(before, maxEvents, nowMs);
    // When most of what the run lists has used its replays, the cause is more likely a fault in the worker than in every record: give none up.
    // A waiting record (its handler answered `EventWaitError`) is not failing: it counts for neither.
    const atLimit = records.filter(
      (r) => (r.replayAttempts ?? 0) >= REPLAY_ATTEMPT_LIMIT && !isWaiting(r),
    ).length;
    // Younger records do not dilute this: a record that was replayed and is still `queued` when it is due again shows the worker failing, as a healthy worker would have finished it.
    const stillFailing = records.filter((r) => {
      const attempts = r.replayAttempts ?? 0;
      return attempts >= 1 && attempts < REPLAY_ATTEMPT_LIMIT && !isWaiting(r);
    }).length;
    // A waiting record is not in the count the limit is compared with either, as it is in neither of the two above.
    const notWaiting = records.filter((r) => !isWaiting(r)).length;
    const holding =
      atLimit >= REPLAY_HOLD_MINIMUM &&
      (atLimit * 2 > notWaiting || stillFailing >= REPLAY_HOLD_MINIMUM);
    if (holding && options.ledger.recordReplayAttempt) log({ code: 'replay_give_up_held' });
    /** How many of the oldest held records this run still replays; a record that is not one of them is only marked, so it leaves the listing for a day. */
    let probes = options.ledger.recordReplayHold ? REPLAY_HOLD_PROBES : 0;
    const tally = {
      enqueued: 0,
      finished: 0,
      unavailable: 0,
      refused: 0,
      failed: 0,
      givenUp: 0,
      held: 0,
    };
    /** Counts a replay that cannot succeed by waiting on the record, and logs it once when it was the last the record gets. */
    const countFailure = async (ids: { eventId: string; type: string }, lastError: string) => {
      try {
        const result = await options.ledger.recordReplayFailure?.(ids.eventId, lastError);
        if (result?.status === 'recorded' && result.failures === REPLAY_FAILURE_LIMIT) {
          tally.givenUp += 1;
          log({ code: 'replay_given_up', ...ids });
        }
      } catch {
        // The next run counts it again; a ledger that cannot write must not stop the rest of this run.
      }
    };
    for (const record of records) {
      const ids = { eventId: record.id, type: record.type };
      let probing = false;
      const waiting = isWaiting(record);
      try {
        if ((await options.ledger.status(record.id)) !== 'queued') {
          tally.finished += 1;
          log({ code: 'duplicate', ...ids });
          continue;
        }
        if (
          (record.replayAttempts ?? 0) >= REPLAY_ATTEMPT_LIMIT &&
          !waiting &&
          options.ledger.recordReplayAttempt
        ) {
          if (holding) {
            // Most records of this run are at the limit: give none up. The oldest few are replayed without counting it (below); the others are marked as seen, so
            // held records cannot fill every place of the run, and all of them come back after a day.
            tally.held += 1;
            if (probes === 0) {
              try {
                await options.ledger.recordReplayHold?.(record.id, new Date(nowMs).toISOString());
              } catch {
                // The next run marks it again.
              }
              continue;
            }
            probes -= 1;
            probing = true;
          } else {
            // Replays of this record were put on the queue and it is still queued: its handler keeps failing. Counting once more takes it out of the listing.
            try {
              const result = await options.ledger.recordReplayAttempt(record.id);
              if (result.status === 'recorded' && result.attempts === REPLAY_ATTEMPT_LIMIT + 1) {
                tally.givenUp += 1;
                log({ code: 'replay_given_up', ...ids });
              }
            } catch {
              // The next run tries again; a ledger that cannot write must not stop the rest of this run.
            }
            continue;
          }
        }
        let raw: Record<string, unknown>;
        try {
          raw = await options.events.retrieve(record.id);
        } catch (error) {
          if (!isObjectGone(error)) throw error;
          tally.unavailable += 1;
          log({ code: 'replay_unavailable', ...ids });
          await countFailure(ids, 'replay_unavailable');
          continue;
        }
        const parsed = parseEventFields(raw, mode);
        if (
          parsed.kind !== 'event' ||
          parsed.event.id !== record.id ||
          parsed.event.type !== record.type
        ) {
          tally.refused += 1;
          log({ code: 'replay_refused', ...ids });
          // Another mode is a setting to fix, not a fault of the record, so only an event that is not the record's counts.
          if (parsed.kind === 'event') await countFailure(ids, 'replay_refused');
          continue;
        }
        await options.queue.enqueue({
          event: parsed.event,
          receivedMs: Date.parse(record.receivedAt),
        });
        tally.enqueued += 1;
        log({ code: 'replay_enqueued', ...ids });
        try {
          // a held probe and a waiting record keep only the time of the replay: neither is a failed replay
          if (probing || (waiting && options.ledger.recordReplayHold))
            await options.ledger.recordReplayHold?.(record.id, new Date(nowMs).toISOString());
          else await options.ledger.recordReplayAttempt?.(record.id, new Date(nowMs).toISOString());
        } catch {
          // Not counted: the record is replayed once more than the limit at worst.
        }
      } catch (error) {
        tally.failed += 1;
        log({
          code: 'replay_failed',
          errorClass: errorClassOf(error),
          ...errorCodeEntry(error),
          ...ids,
        });
      }
    }
    return { found: records.length, ...tally };
  };
}
