import { parseEventFields, type ProcessResult, type WebhookEvent } from '../webhook/handler.js';
import { clientMode } from '../mode.js';

/** Stripe keeps events for 30 days and the Events API returns nothing older. */
export const EVENTS_RETENTION_DAYS = 30;
/** Events newer than this much inside the 30 days are requested, so the request never sits on the edge of what Stripe still holds. */
const MARGIN_SECONDS = 3600;
/** The Events API takes at most this many event types in one request. */
const MAX_TYPES_PER_REQUEST = 20;

export interface EventsListParams {
  readonly types: readonly string[];
  readonly created: { readonly gte: number; readonly lte?: number };
  /** When false, only events that are still pending or failed every delivery attempt to a webhook endpoint. */
  readonly delivery_success?: boolean;
  readonly starting_after?: string;
  /** Fetches the page of events just newer than this one (still newest first); not sent together with `starting_after`. */
  readonly ending_before?: string;
  readonly limit: number;
}

export interface EventsPage {
  readonly data: readonly Record<string, unknown>[];
  readonly has_more: boolean;
}

/** The one Stripe call the backfill makes. A fake fits it in tests; `createStripeEventsApi` is the real one. */
export interface EventsApi {
  list(params: EventsListParams): Promise<EventsPage>;
}

export interface BackfillOptions {
  readonly events: EventsApi;
  /** Runs one event through the handlers and records it once, for example the function from `createEventProcessor`. */
  readonly process: (event: WebhookEvent, receivedMs?: number) => Promise<ProcessResult>;
  /** The event types to recover, normally the keys of the handlers. */
  readonly types: readonly string[];
  /** Only events whose delivery failed (default true). False lists every event of those types in the last 30 days. */
  readonly undeliveredOnly?: boolean;
  /**
   * The most events one run records (default 1000). Events recorded before, refused or failed do not count, so later runs reach the rest of
   * a backlog. Every run still pages through the whole backlog once to find its oldest event, but holds only a page of events at a time.
   */
  readonly maxEvents?: number;
  /**
   * The most events in a row that may fail before the run stops (default 100), so an outage does not send the whole backlog through the
   * processor. An event that is recorded, or was recorded before, starts the count again.
   */
  readonly maxFailures?: number;
  /** Events per request, 1 to 100 (default 100). */
  readonly pageSize?: number;
  /**
   * Only events created at or after this time (seconds since the epoch). A run pages through the events newer than this one to find its oldest, so a later
   * start means less work for each run. It cannot reach back past the 30 days Stripe keeps.
   */
  readonly since?: number;
  /** Only events created at or before this time (seconds since the epoch). Not before `since`. */
  readonly until?: number;
  /**
   * Where the run before stopped: its `last`. The run starts at that event's second and leaves out that one event, so it does not read
   * the part of the backlog the run before handled. It is the same as a `since` of that second, with that one event left out: the other events of the second are
   * handled again if they were not before, and the event record answers the ones that were as duplicates.
   */
  readonly resumeAfter?: EventPosition;
  /**
   * The most time a run may take, in milliseconds. When it is used up the run stops cleanly with `stopped: 'time_limit'` and still returns its counts and
   * `last`, so a caller that must finish inside a limit of its own always gets its summary. It is checked before each request to Stripe and before each
   * event. If it runs out while the run is still paging to its oldest event, nothing is handled; pass `since` or `resumeAfter` to start nearer the end of the backlog.
   * Without it, a run has no time limit of its own.
   */
  readonly timeBudgetMs?: number;
  readonly now?: () => number;
}

/** Where an event sits in the backlog: its id and the second it was created, which together give the oldest-first order the backfill handles events in. */
export interface EventPosition {
  readonly id: string;
  /** Seconds since the epoch. */
  readonly created: number;
}

export interface BackfillResult {
  /** Events listed from the Events API. */
  readonly listed: number;
  /** Events handled and recorded now. */
  readonly applied: number;
  /** Events recorded now because no handler wanted them or the handler skipped them. */
  readonly skipped: number;
  /** Events that had been recorded before and were left alone. */
  readonly duplicates: number;
  /** Events refused: another mode than the events client's, or not a usable event. */
  readonly refused: number;
  /** Events whose handler or store failed; nothing was recorded for them. */
  readonly failed: number;
  /** Why the run stopped. */
  readonly stopped: 'complete' | 'retention_limit' | 'max_events' | 'max_failures' | 'time_limit';
  /**
   * The last event the run handled, in oldest-first order, before its first failure: pass it as `resumeAfter` to go on from there. It stops moving at the
   * first event whose handler failed, so that event is tried again. The `resumeAfter` the run was given when it handled nothing, and none when there was none.
   */
  readonly last?: EventPosition;
  /**
   * The last event the run went through in oldest-first order, a failed one included: the same as `last` when nothing failed. A caller that
   * gives up on an event that fails run after run can resume from here, knowing that it leaves that event unhandled.
   */
  readonly reached?: EventPosition;
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

type RawEvent = Record<string, unknown>;

const createdOf = (event: RawEvent): number =>
  typeof event['created'] === 'number' ? event['created'] : 0;
const idOf = (event: RawEvent | undefined): string | undefined => {
  const id = event?.['id'];
  return typeof id === 'string' ? id : undefined;
};
/** Oldest first; events of the same second by id. */
const oldestFirst = (a: RawEvent, b: RawEvent): number =>
  createdOf(a) - createdOf(b) || String(a['id']).localeCompare(String(b['id']));

/**
 * Builds a job that recovers missed events. It lists events through the Events API (by default only undelivered ones, from the last 30 days, in
 * pages), runs them through the same processor the webhook uses from the oldest, and so an event that was recorded before is skipped and
 * running the job twice changes nothing the second time. An event that is not in the mode of the events client is refused. Stripe lists newest
 * first, so a run pages to the oldest event keeping only the last page, then pages back towards the newest with `ending_before` and handles
 * each page as it arrives: it never holds more than a page for each batch of 20 event types.
 */
export function createBackfill(options: BackfillOptions): () => Promise<BackfillResult> {
  const now = options.now ?? Date.now;
  const maxEvents = options.maxEvents ?? 1000;
  const maxFailures = options.maxFailures ?? 100;
  const limit = options.pageSize ?? 100;
  if (!Number.isInteger(maxEvents) || maxEvents < 1)
    throw new RangeError('maxEvents must be a whole number of at least 1');
  if (!Number.isInteger(maxFailures) || maxFailures < 1)
    throw new RangeError('maxFailures must be a whole number of at least 1');
  if (!Number.isInteger(limit) || limit < 1 || limit > 100)
    throw new RangeError('pageSize must be a whole number from 1 to 100');
  const budget: unknown = options.timeBudgetMs;
  if (
    budget !== undefined &&
    (typeof budget !== 'number' || !Number.isInteger(budget) || budget < 1)
  )
    throw new RangeError('timeBudgetMs must be a whole number of at least 1');
  if (options.types.length === 0) throw new RangeError('types must list at least one event type');
  const isSecond = (value: unknown): value is number =>
    typeof value === 'number' && Number.isInteger(value) && value >= 0;
  if (options.since !== undefined && !isSecond(options.since))
    throw new RangeError('since must be a whole number of seconds, 0 or more');
  if (options.until !== undefined && !isSecond(options.until))
    throw new RangeError('until must be a whole number of seconds, 0 or more');
  if (options.since !== undefined && options.until !== undefined && options.until < options.since)
    throw new RangeError('until must not be before since');
  const resume = options.resumeAfter;
  if (
    resume !== undefined &&
    (typeof resume.id !== 'string' || resume.id === '' || !isSecond(resume.created))
  )
    throw new RangeError('resumeAfter must hold the id and the creation second of an event');

  const mode = clientMode(options.events);
  const types = [...new Set(options.types)];

  return async () => {
    const cutoff = Math.max(
      Math.floor(now() / 1000) - EVENTS_RETENTION_DAYS * 86_400 + MARGIN_SECONDS,
      options.since ?? 0,
      resume?.created ?? 0,
    );
    const progress = { listed: 0, reachedLimit: false, outOfTime: false };
    const started = now();
    const timeUp = (): boolean => {
      if (options.timeBudgetMs !== undefined && now() - started >= options.timeBudgetMs)
        progress.outOfTime = true;
      return progress.outOfTime;
    };

    const list = async (params: EventsListParams): Promise<EventsPage> => {
      try {
        return await options.events.list(params);
      } catch {
        throw new Error('events_list_failed');
      }
    };

    /** The events of one batch of types, oldest first. */
    async function* oneBatch(batch: readonly string[]): AsyncGenerator<RawEvent> {
      const base = {
        types: batch,
        created: { gte: cutoff, ...(options.until === undefined ? {} : { lte: options.until }) },
        ...(options.undeliveredOnly === false ? {} : { delivery_success: false }),
        limit,
      };
      // Newest to oldest: count the events and keep only the page that holds the oldest ones.
      let after: string | undefined;
      let kept: RawEvent[] = [];
      let keptNewest: string | undefined;
      let keptIsFirstPage = true;
      for (let pageNumber = 1; ; pageNumber += 1) {
        // out of time while still looking for the oldest event: nothing may be handled out of order
        if (timeUp()) return;
        const page = await list({
          ...base,
          ...(after === undefined ? {} : { starting_after: after }),
        });
        const inRange: RawEvent[] = [];
        let reachedLimit = false;
        for (const raw of page.data) {
          const created = raw['created'];
          if (typeof created === 'number' && created < cutoff) {
            reachedLimit = true; // events come newest first: everything after this one is older still
            break;
          }
          if (idOf(raw) !== undefined) inRange.push(raw);
        }
        progress.listed += inRange.length;
        if (inRange.length > 0) {
          kept = inRange;
          keptNewest = idOf(page.data[0]);
          keptIsFirstPage = pageNumber === 1;
        }
        if (reachedLimit) {
          progress.reachedLimit = true;
          break;
        }
        const lastId = idOf(page.data[page.data.length - 1]);
        if (!page.has_more || lastId === undefined) break;
        after = lastId;
      }
      yield* [...kept].sort(oldestFirst);
      // Oldest to newest: each page just newer than the one before, handled before the next is asked for.
      let before = keptIsFirstPage ? undefined : keptNewest;
      while (before !== undefined) {
        if (timeUp()) return;
        const page = await list({ ...base, ending_before: before });
        yield* page.data.filter((raw) => idOf(raw) !== undefined).sort(oldestFirst);
        before = page.has_more ? idOf(page.data[0]) : undefined;
      }
    }

    const streams = chunks(types, MAX_TYPES_PER_REQUEST).map((batch) => oneBatch(batch));
    const heads: IteratorResult<RawEvent, undefined>[] = [];
    try {
      for (const stream of streams) heads.push(await stream.next());
      let stopped: BackfillResult['stopped'] = progress.reachedLimit
        ? 'retention_limit'
        : 'complete';
      const tally = { applied: 0, skipped: 0, duplicates: 0, refused: 0, failed: 0 };
      let failedInARow = 0;
      let previousId: string | undefined;
      let last: EventPosition | undefined = resume;
      let reached: EventPosition | undefined = resume;
      let moving = true;
      for (;;) {
        // the oldest event among the batches
        let pick = -1;
        heads.forEach((head, index) => {
          if (head.done === true) return;
          const best = heads[pick];
          if (pick < 0 || (best?.done === false && oldestFirst(head.value, best.value) < 0))
            pick = index;
        });
        const stream = streams[pick];
        const head = heads[pick];
        if (stream === undefined || head === undefined || head.done === true) break;
        const raw = head.value;
        heads[pick] = await stream.next();
        if (timeUp()) {
          stopped = 'time_limit';
          break;
        }
        const id = idOf(raw);
        if (id === previousId) continue; // the same event listed for two batches
        previousId = id;
        // Only the event the run before ended on is left out. Stripe gives no order inside a second, so others of that second may still be unhandled; the event record answers repeats.
        if (resume !== undefined && id === resume.id && createdOf(raw) === resume.created) continue;
        // Only events recorded now count: ones recorded before stay listed at Stripe, and counting them would hide the rest for good.
        if (tally.applied + tally.skipped >= maxEvents) {
          stopped = 'max_events';
          break;
        }
        const advance = (): void => {
          if (id === undefined) return;
          reached = { id, created: createdOf(raw) };
          if (moving) last = reached;
        };
        const parsed = parseEventFields(raw, mode);
        if (parsed.kind !== 'event') {
          tally.refused += 1;
          advance();
          continue;
        }
        try {
          const result = await options.process(parsed.event);
          failedInARow = 0;
          if (result.status === 'duplicate') tally.duplicates += 1;
          else if (result.outcome === 'applied') tally.applied += 1;
          else tally.skipped += 1;
          advance();
        } catch {
          moving = false;
          advance();
          tally.failed += 1;
          failedInARow += 1;
          if (failedInARow >= maxFailures) {
            stopped = 'max_failures';
            break;
          }
        }
      }
      // a stream that ended early for want of time left events unhandled
      if (progress.outOfTime && (stopped === 'complete' || stopped === 'retention_limit'))
        stopped = 'time_limit';
      return {
        listed: progress.listed,
        ...tally,
        stopped,
        ...(last === undefined ? {} : { last }),
        ...(reached === undefined ? {} : { reached }),
      };
    } finally {
      await Promise.all(streams.map((stream) => stream.return(undefined)));
    }
  };
}
