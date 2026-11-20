import type { WebhookEvent } from './handler.js';

/**
 * What goes onto the queue for one accepted event: the verified event and when it was received. The event body travels through the queue (the
 * worker needs it to pick the handler); the ledger never keeps it. A queue built on a service such as Cloud Tasks holds the job until it has run.
 */
export interface QueuedEvent {
  readonly event: WebhookEvent;
  readonly receivedMs: number;
}

/**
 * The one thing the endpoint needs from a queue. It must accept the same event more than once (a delivery that is repeated while its job is
 * still unfinished enqueues it again), and it must deliver a job to the worker again after the worker threw. Resolve only when the job is
 * safely queued: a rejection makes the endpoint answer 500 so Stripe delivers the event again.
 */
export interface EventQueue {
  enqueue(job: QueuedEvent): Promise<void>;
}

/** An in-memory queue for tests and local runs: it keeps every enqueued job in order. */
export interface MemoryEventQueue extends EventQueue {
  readonly jobs: QueuedEvent[];
  /** Removes and returns the oldest job, or undefined when there is none. */
  take(): QueuedEvent | undefined;
}

export function createMemoryEventQueue(): MemoryEventQueue {
  const jobs: QueuedEvent[] = [];
  return {
    jobs,
    enqueue(job) {
      jobs.push(job);
      return Promise.resolve();
    },
    take: () => jobs.shift(),
  };
}
