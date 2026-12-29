import {
  defineDeliveryConfig,
  verifyDelivery,
  type LogEntry,
  type WebhookRequest,
  type WebhookResponse,
} from './handler.js';
import type { EventLedger } from './ledger.js';
import type { EventQueue, QueuedEvent } from './queue.js';
import type { StripeKeyMode } from '../api-key.js';

export interface QueuedWebhookInput {
  /** The endpoint signing secret (`whsec_...`), or a list of up to five while one endpoint is replaced by another. Supplied from a secret parameter at run time. */
  readonly endpointSecret: string | readonly string[];
  readonly ledger: EventLedger;
  readonly queue: EventQueue;
  /** Seconds between the signing time and now that are still accepted. 1 to 3600, default 300. */
  readonly toleranceSeconds?: number;
  /** Days an event record is kept before its `expiresAt` allows deletion. 1 to 365, default 30. */
  readonly ttlDays?: number;
  /** Largest accepted request body in bytes. Default 1 MiB. */
  readonly maxBodyBytes?: number;
  /** The Stripe API version the kit expects events in (default the pinned one). */
  readonly apiVersion?: string;
  /** The mode of the events to accept: `stripeKeyMode(key)` with the key the worker's handlers use. Default test. */
  readonly mode?: StripeKeyMode;
  readonly now?: () => number;
  readonly log?: (entry: LogEntry) => void;
}

const DAY_MS = 86_400_000;

function requireMethods(value: unknown, names: readonly string[], what: string): void {
  for (const name of names) {
    if (typeof (value as Record<string, unknown> | undefined)?.[name] !== 'function') {
      throw new TypeError(`${what} must provide ${names.join(' and ')}`);
    }
  }
}

/**
 * The endpoint of the queued flow. It runs the same checks as `createWebhookHandler` (method, size, signature on the raw body, age, event shape,
 * mode), records the event as `queued` once, puts a job on the queue and answers 200 at once: no handler runs, no Stripe call is made and nothing is
 * written except the record, so a slow handler cannot make Stripe time out. The worker (`createEventWorker`) runs the handler from the queue.
 *
 * A first delivery answers `{ received: true, queued: true }`. A repeat of an event whose job has not finished enqueues it again (the first enqueue
 * may have been lost) and answers `{ received: true, duplicate: true, queued: true }`; a repeat of a finished event enqueues nothing and answers
 * `{ received: true, duplicate: true }`. If the ledger or the queue fails the answer is 500 and Stripe delivers the event again; the record, if
 * it was made, stays `queued` and the repeat enqueues the job.
 */
export function createQueuedWebhookHandler(
  input: QueuedWebhookInput,
): (request: WebhookRequest) => Promise<WebhookResponse> {
  const delivery = defineDeliveryConfig(input);
  requireMethods(input.ledger, ['reserve', 'status', 'complete'], 'ledger');
  requireMethods(input.queue, ['enqueue'], 'queue');
  const now = input.now ?? Date.now;
  const log = input.log ?? (() => undefined);
  const ok = (body: WebhookResponse['body']): WebhookResponse => ({ status: 200, body });

  return async (request) => {
    const verified = verifyDelivery(delivery, request, now, log);
    if (!verified.ok) return verified.response;
    const { event, receivedMs } = verified;
    const job: QueuedEvent = { event, receivedMs };
    let reserved: Awaited<ReturnType<EventLedger['reserve']>>;
    try {
      reserved = await input.ledger.reserve({
        id: event.id,
        type: event.type,
        receivedAt: new Date(receivedMs).toISOString(),
        expiresAt: new Date(receivedMs + delivery.ttlDays * DAY_MS).toISOString(),
      });
    } catch {
      log({ code: 'processing_failed', eventId: event.id, type: event.type });
      return { status: 500, body: { error: 'processing_failed' } };
    }
    if (reserved.status === 'known' && reserved.outcome !== 'queued') {
      log({ code: 'duplicate', eventId: event.id, type: event.type });
      return ok({ received: true, duplicate: true });
    }
    try {
      await input.queue.enqueue(job);
    } catch {
      log({ code: 'enqueue_failed', eventId: event.id, type: event.type });
      return { status: 500, body: { error: 'enqueue_failed' } }; // the record stays queued: Stripe's retry enqueues the job
    }
    log({
      code: reserved.status === 'new' ? 'queued' : 'duplicate',
      eventId: event.id,
      type: event.type,
    });
    return reserved.status === 'new'
      ? ok({ received: true, queued: true })
      : ok({ received: true, duplicate: true, queued: true });
  };
}
