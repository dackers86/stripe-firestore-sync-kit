import { parseEventFields, type LogEntry } from './handler.js';
import { errorClassOf, errorCodeEntry, isObjectGone } from './gone.js';
import type { EventLedger, QueuedRecordFinder } from './ledger.js';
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
  /** The ledger of the queued endpoint. Both ledgers of the kit can list their queued records. */
  readonly ledger: EventLedger & QueuedRecordFinder;
  /** The queue the endpoint puts jobs on. */
  readonly queue: EventQueue;
  /** Fetches an event from Stripe by its id, with the key of the worker's handlers. */
  readonly events: EventRetrieveApi;
  /** A record is replayed only once it has been `queued` this long, so a job the queue still retries is left alone. 1 to 43200, default 60. */
  readonly minAgeMinutes?: number;
  /** The most records one run replays (default 100, 1 to 1000). Later runs take the rest. */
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
}

const MINUTE_MS = 60_000;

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
 * itself skips an event that is already finished, so a run that overlaps a retry, or two runs, record nothing twice. Run it on a schedule.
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
    const records = await options.ledger.findQueued(before, maxEvents);
    const tally = { enqueued: 0, finished: 0, unavailable: 0, refused: 0, failed: 0 };
    for (const record of records) {
      const ids = { eventId: record.id, type: record.type };
      try {
        if ((await options.ledger.status(record.id)) !== 'queued') {
          tally.finished += 1;
          log({ code: 'duplicate', ...ids });
          continue;
        }
        let raw: Record<string, unknown>;
        try {
          raw = await options.events.retrieve(record.id);
        } catch (error) {
          if (!isObjectGone(error)) throw error;
          tally.unavailable += 1;
          log({ code: 'replay_unavailable', ...ids });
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
          continue;
        }
        await options.queue.enqueue({
          event: parsed.event,
          receivedMs: Date.parse(record.receivedAt),
        });
        tally.enqueued += 1;
        log({ code: 'replay_enqueued', ...ids });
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
