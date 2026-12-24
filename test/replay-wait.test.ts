import { describe, expect, it } from 'vitest';
import {
  createEventWorker,
  createFirestoreEventLedger,
  createMemoryEventLedger,
  createMemoryEventQueue,
  createQueuedEventReplay,
  EventWaitError,
  REPLAY_ATTEMPT_LIMIT,
  type EventLedger,
  type LogEntry,
  type QueuedRecordFinder,
  type ReplayAttemptRecorder,
  type ReplayFailureRecorder,
  type ReplayWaitRecorder,
} from '../src/index.js';
import { createFakeFirestore } from './support/fake-firestore.js';
import { eventBody } from './support/sign.js';

const START_MS = Date.parse('2026-11-20T12:00:00Z');
const HOUR_MS = 3_600_000;
const EVENT = JSON.parse(eventBody()) as Record<string, unknown>;

type Ledger = EventLedger &
  QueuedRecordFinder &
  ReplayAttemptRecorder &
  ReplayFailureRecorder &
  ReplayWaitRecorder;

const record = (id: string, receivedMs: number) => ({
  id,
  type: 'customer.subscription.updated',
  receivedAt: new Date(receivedMs).toISOString(),
  expiresAt: new Date(receivedMs + 30 * 24 * HOUR_MS).toISOString(),
});

const source = (id: string) => ({
  mode: 'test' as const,
  retrieve: () => Promise.resolve({ ...EVENT, id }),
});

/** A handler that answers "not yet" until `ready()`, and fails for any other reason while `broken()`. */
function setup(ledger: Ledger, state: { ready: boolean; broken: boolean }) {
  const queue = createMemoryEventQueue();
  const logs: LogEntry[] = [];
  let nowMs = START_MS;
  const worker = createEventWorker({
    ledger,
    handlers: {
      'customer.subscription.updated': () => {
        if (state.broken) return Promise.reject(new Error('down'));
        return state.ready
          ? Promise.resolve()
          : Promise.reject(new EventWaitError('the payment has no document yet'));
      },
    },
    log: (entry) => logs.push(entry),
    now: () => nowMs,
  });
  const replay = createQueuedEventReplay({
    ledger,
    queue,
    events: source('evt_a'),
    now: () => nowMs,
    log: (entry) => logs.push(entry),
  });
  /** One replay run every hour for `hours` hours, each job run by the worker. */
  const hourly = async (hours: number) => {
    let givenUp = 0;
    let enqueued = 0;
    for (let i = 0; i < hours; i += 1) {
      nowMs += HOUR_MS;
      const result = await replay();
      givenUp += result.givenUp;
      enqueued += result.enqueued;
      for (let job = queue.take(); job !== undefined; job = queue.take()) {
        await worker(job).catch(() => undefined);
      }
    }
    return { givenUp, enqueued };
  };
  /** Advances an hour, runs the replay once and returns the job it put on the queue. */
  const nextJob = async () => {
    nowMs += 2 * HOUR_MS; // a record is replayed only once it is an hour old
    await replay();
    return queue.take();
  };
  return { logs, hourly, worker, nextJob };
}

describe.each([
  ['memory', () => createMemoryEventLedger() as Ledger],
  ['firestore', () => createFirestoreEventLedger(createFakeFirestore()) as Ledger],
] as const)('a handler that has to wait, in the %s ledger', (_name, make) => {
  it('does not give the record up while it waits for more than eight days, and finishes it once the handler can', async () => {
    const ledger = make();
    await ledger.reserve(record('evt_a', START_MS));
    const state = { ready: false, broken: false };
    const t = setup(ledger, state);
    const waited = await t.hourly(8 * 24);
    expect(waited.givenUp).toBe(0);
    expect(waited.enqueued).toBeGreaterThan(REPLAY_ATTEMPT_LIMIT);
    expect(t.logs.filter((l) => l.code === 'replay_given_up')).toEqual([]);
    expect(await ledger.status('evt_a')).toBe('queued');
    state.ready = true;
    await t.hourly(2);
    expect(await ledger.status('evt_a')).toBe('applied');
  });

  it('still counts a replay whose handler fails for another reason after it waited', async () => {
    const ledger = make();
    await ledger.reserve(record('evt_a', START_MS));
    const state = { ready: false, broken: false };
    const t = setup(ledger, state);
    await t.hourly(6);
    state.broken = true;
    const failed = await t.hourly(2 * 24 + 40);
    expect(failed.givenUp).toBe(1);
    expect(t.logs.filter((l) => l.code === 'replay_given_up')).toHaveLength(1);
  });

  it('replays a waiting record no more often than once an hour', async () => {
    const ledger = make();
    await ledger.reserve(record('evt_a', START_MS));
    const t = setup(ledger, { ready: false, broken: false });
    const first = await t.hourly(2);
    const again = await t.hourly(5);
    expect(first.enqueued).toBe(1);
    expect(again.enqueued).toBe(5);
  });
});

describe('the worker when the handler waits', () => {
  it('logs the wait as its own code, leaves the record queued and still fails the job so the queue retries it', async () => {
    const ledger = createMemoryEventLedger();
    await ledger.reserve(record('evt_a', START_MS));
    const t = setup(ledger, { ready: false, broken: false });
    const job = await t.nextJob();
    await expect(t.worker(job as never)).rejects.toThrow('processing_failed');
    expect(t.logs).toContainEqual(
      expect.objectContaining({ code: 'event_waiting', eventId: 'evt_a' }),
    );
    expect(t.logs.some((l) => l.code === 'processing_failed')).toBe(false);
    expect(await ledger.status('evt_a')).toBe('queued');
  });
});
