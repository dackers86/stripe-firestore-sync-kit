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
  readonly created: { readonly gte: number };
  /** When false, only events that are still pending or failed every delivery attempt to a webhook endpoint. */
  readonly delivery_success?: boolean;
  readonly starting_after?: string;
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
   * a backlog. Every run still lists the whole backlog.
   */
  readonly maxEvents?: number;
  /**
   * The most events in a row that may fail before the run stops (default 100), so an outage does not send the whole backlog through the
   * processor. An event that is recorded, or was recorded before, starts the count again.
   */
  readonly maxFailures?: number;
  /** Events per request, 1 to 100 (default 100). */
  readonly pageSize?: number;
  readonly now?: () => number;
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
  readonly stopped: 'complete' | 'retention_limit' | 'max_events' | 'max_failures';
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Builds a job that recovers missed events. It lists events through the Events API (by default only undelivered ones, from the last 30 days, in
 * pages), puts them in order from the oldest, and runs each through the same processor the webhook uses, so an event that was recorded before is
 * skipped and running the job twice changes nothing the second time. An event that is not in the mode of the events client is refused.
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
  if (options.types.length === 0) throw new RangeError('types must list at least one event type');

  const mode = clientMode(options.events);

  return async () => {
    const cutoff = Math.floor(now() / 1000) - EVENTS_RETENTION_DAYS * 86_400 + MARGIN_SECONDS;
    const found = new Map<string, Record<string, unknown>>();
    let stopped: BackfillResult['stopped'] = 'complete';
    for (const types of chunks(options.types, MAX_TYPES_PER_REQUEST)) {
      let after: string | undefined;
      for (;;) {
        let page: EventsPage;
        try {
          page = await options.events.list({
            types,
            created: { gte: cutoff },
            ...(options.undeliveredOnly === false ? {} : { delivery_success: false }),
            ...(after === undefined ? {} : { starting_after: after }),
            limit,
          });
        } catch {
          throw new Error('events_list_failed');
        }
        let reachedLimit = false;
        for (const raw of page.data) {
          const created = raw['created'];
          if (typeof created === 'number' && created < cutoff) {
            reachedLimit = true; // events come newest first: everything after this one is older still
            break;
          }
          const id = raw['id'];
          if (typeof id === 'string') found.set(id, raw);
        }
        const last = page.data[page.data.length - 1];
        const lastId = last?.['id'];
        if (reachedLimit) {
          stopped = 'retention_limit';
          break;
        }
        if (!page.has_more || typeof lastId !== 'string') break;
        after = lastId;
      }
    }

    const ordered = [...found.values()].sort((a, b) => {
      const ca = typeof a['created'] === 'number' ? a['created'] : 0;
      const cb = typeof b['created'] === 'number' ? b['created'] : 0;
      return ca - cb || String(a['id']).localeCompare(String(b['id']));
    });
    const tally = { applied: 0, skipped: 0, duplicates: 0, refused: 0, failed: 0 };
    let failedInARow = 0;
    for (const raw of ordered) {
      // Only events recorded now count: ones recorded before stay listed at Stripe, and counting them would hide the rest for good.
      if (tally.applied + tally.skipped >= maxEvents) {
        stopped = 'max_events';
        break;
      }
      const parsed = parseEventFields(raw, mode);
      if (parsed.kind !== 'event') {
        tally.refused += 1;
        continue;
      }
      try {
        const result = await options.process(parsed.event);
        failedInARow = 0;
        if (result.status === 'duplicate') tally.duplicates += 1;
        else if (result.outcome === 'applied') tally.applied += 1;
        else tally.skipped += 1;
      } catch {
        tally.failed += 1;
        failedInARow += 1;
        if (failedInARow >= maxFailures) {
          stopped = 'max_failures';
          break;
        }
      }
    }
    return { listed: found.size, ...tally, stopped };
  };
}
