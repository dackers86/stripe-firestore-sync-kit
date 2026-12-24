import {
  parseEventFields,
  readHandlerResult,
  type EventHandler,
  type LogEntry,
  type WebhookEvent,
} from './handler.js';
import { errorClassOf, errorCodeEntry } from './gone.js';
import type { EventLedger, LedgerOutcome, ReplayWaitRecorder } from './ledger.js';
import { isEventWait } from './wait.js';
import type { QueuedEvent } from './queue.js';
import { agreedMode } from '../mode.js';
import type { StripeKeyMode } from '../api-key.js';

function requireMethods(value: unknown, names: readonly string[], what: string): void {
  for (const name of names) {
    if (typeof (value as Record<string, unknown> | undefined)?.[name] !== 'function') {
      throw new TypeError(`${what} must provide ${names.join(' and ')}`);
    }
  }
}

export interface EventWorkerInput {
  /** A ledger that can also mark a record as waiting (`ReplayWaitRecorder`, as both ledgers of the kit can) lets the replay leave a waiting record's attempts alone. */
  readonly ledger: EventLedger & Partial<ReplayWaitRecorder>;
  /** Work to do per event type. A type without a handler is recorded as skipped. */
  readonly handlers?: Readonly<Record<string, EventHandler>>;
  /** Needed only for handlers of the app, as for the webhook handler. A mode that differs from the handlers' throws. */
  readonly mode?: StripeKeyMode;
  readonly log?: (entry: LogEntry) => void;
  /** The clock, in milliseconds since the epoch. Tests replace it. */
  readonly now?: () => number;
}

/** What one run of the worker came to. */
export type WorkerResult =
  | {
      readonly status: 'done';
      readonly outcome: Exclude<LedgerOutcome, 'queued'>;
      readonly reason?: string;
    }
  | { readonly status: 'duplicate' }
  | { readonly status: 'invalid_job' };

/**
 * The worker of the queued flow: it takes one job from the queue, runs the handler for its event type and moves the record from `queued` to
 * `applied` or `skipped` (a handler that answers `{ skipped: code }` skips). A job whose event is already finished is left alone. A job that is not a
 * usable event of the worker's mode is dropped (`invalid_job`) without running anything. When the handler or the ledger fails it throws `processing_failed`
 * and leaves the record `queued`, so the queue's retry runs the job again; there is never a second record. Handlers must be safe to run again,
 * and two runs of one job at the same time are possible, as in the inline flow: the first to finish completes the record.
 */
export function createEventWorker(
  input: EventWorkerInput,
): (job: QueuedEvent) => Promise<WorkerResult> {
  requireMethods(input.ledger, ['reserve', 'status', 'complete'], 'ledger');
  const log = input.log ?? (() => undefined);
  const mode = agreedMode(input.handlers ?? {}, input.mode) ?? 'test';
  return async (job) => {
    const fields: unknown = (job as Partial<QueuedEvent> | null | undefined)?.event;
    const parsed =
      typeof fields === 'object' && fields !== null && !Array.isArray(fields)
        ? parseEventFields(fields as Record<string, unknown>, mode)
        : undefined;
    if (parsed?.kind !== 'event') {
      log({ code: 'invalid_job' });
      return { status: 'invalid_job' };
    }
    const event: WebhookEvent = parsed.event;
    try {
      const known = await input.ledger.status(event.id);
      if (known === 'applied' || known === 'skipped') {
        log({ code: 'duplicate', eventId: event.id, type: event.type });
        return { status: 'duplicate' };
      }
      const handler = input.handlers?.[event.type];
      const result = handler === undefined ? undefined : await handler(event);
      const { skip: reason, also } = readHandlerResult(result);
      const outcome = handler === undefined || reason !== undefined ? 'skipped' : 'applied';
      await input.ledger.complete(event.id, outcome, reason);
      for (const code of also) {
        log({ code: 'handler_skipped', reason: code, eventId: event.id, type: event.type });
      }
      log({
        code: outcome,
        ...(reason === undefined ? {} : { reason }),
        eventId: event.id,
        type: event.type,
      });
      return { status: 'done', outcome, ...(reason === undefined ? {} : { reason }) };
    } catch (error) {
      if (isEventWait(error)) {
        // not a fault: the handler needs something that is not there yet. The record is marked, so the replay does not count its replays.
        log({ code: 'event_waiting', eventId: event.id, type: event.type });
        try {
          await input.ledger.recordReplayWait?.(
            event.id,
            new Date((input.now ?? Date.now)()).toISOString(),
          );
        } catch {
          // Not marked: the replay counts the replays of this record, as it did before.
        }
      } else {
        log({
          code: 'processing_failed',
          errorClass: errorClassOf(error),
          ...errorCodeEntry(error),
          eventId: event.id,
          type: event.type,
        });
      }
      // eslint-disable-next-line preserve-caught-error -- the cause is left off on purpose: its message may carry ids
      throw new Error('processing_failed'); // the record stays queued: the queue's retry runs the job again, for a wait as for a failure
    }
  };
}
