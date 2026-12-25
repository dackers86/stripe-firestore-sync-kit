import { describe, expect, it } from 'vitest';
import {
  createFirestoreEventLedger,
  createMemoryEventLedger,
  createMemoryEventQueue,
  createQueuedEventReplay,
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

const START_MS = Date.parse('2026-11-01T12:00:00Z');
const NOW_MS = Date.parse('2026-11-20T12:00:00Z');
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
  expiresAt: new Date(receivedMs + 60 * 24 * HOUR_MS).toISOString(),
});

function setup(ledger: Ledger) {
  const queue = createMemoryEventQueue();
  const logs: LogEntry[] = [];
  let nowMs = NOW_MS;
  const replay = createQueuedEventReplay({
    ledger,
    queue,
    events: { mode: 'test' as const, retrieve: (id: string) => Promise.resolve({ ...EVENT, id }) },
    now: () => nowMs,
    log: (entry) => logs.push(entry),
  });
  /** Runs the replay once and returns the ids it put on the queue; with `stillWaiting`, the worker finds each of them waiting again, as it does for a handler that waits. */
  const run = async (stillWaiting = false) => {
    const result = await replay();
    const ids: string[] = [];
    for (let job = queue.take(); job !== undefined; job = queue.take()) {
      ids.push(job.event.id);
      if (stillWaiting) await ledger.recordReplayWait(job.event.id, new Date(nowMs).toISOString());
    }
    return { result, ids };
  };
  return {
    logs,
    run,
    advance: (ms: number) => {
      nowMs += ms;
    },
  };
}

const waiting = async (ledger: Ledger, id: string, receivedMs: number) => {
  await ledger.reserve(record(id, receivedMs));
  await ledger.recordReplayWait(id, new Date(NOW_MS - 2 * HOUR_MS).toISOString());
};

describe.each([
  ['memory', () => createMemoryEventLedger() as Ledger],
  ['firestore', () => createFirestoreEventLedger(createFakeFirestore()) as Ledger],
] as const)('waiting records in a replay run, in the %s ledger', (_name, make) => {
  it('does not let 120 waiting records keep the newer records out of every run', async () => {
    const ledger = make();
    for (let i = 0; i < 120; i += 1)
      await waiting(ledger, `evt_w${String(i).padStart(3, '0')}`, START_MS + i * 1000);
    for (let i = 0; i < 5; i += 1)
      await ledger.reserve(record(`evt_n${String(i)}`, START_MS + 10 * HOUR_MS + i * 1000));
    const t = setup(ledger);
    const { ids } = await t.run();
    expect(ids).toHaveLength(100);
    for (let i = 0; i < 5; i += 1) expect(ids).toContain(`evt_n${String(i)}`);
  });

  it('still replays every waiting record when there are more of them than places in a run', async () => {
    const ledger = make();
    for (let i = 0; i < 120; i += 1)
      await waiting(ledger, `evt_w${String(i).padStart(3, '0')}`, START_MS + i * 1000);
    const t = setup(ledger);
    const seen = new Set<string>();
    for (let hour = 0; hour < 3; hour += 1) {
      const { ids } = await t.run(true);
      for (const id of ids) seen.add(id);
      t.advance(HOUR_MS);
    }
    expect(seen.size).toBe(120);
  });

  it('holds the give-ups when most records that are not waiting are at the limit', async () => {
    const ledger = make();
    const longAgo = (n: number) => new Date(NOW_MS - (40 - n) * 24 * HOUR_MS).toISOString();
    const replays = async (id: string, count: number) => {
      for (let n = 0; n < count; n += 1) await ledger.recordReplayAttempt(id, longAgo(count - n));
    };
    for (let i = 0; i < 6; i += 1) {
      await ledger.reserve(record(`evt_l${String(i)}`, START_MS + i * 1000));
      await replays(`evt_l${String(i)}`, REPLAY_ATTEMPT_LIMIT);
    }
    for (let i = 0; i < 3; i += 1) {
      await ledger.reserve(record(`evt_f${String(i)}`, START_MS + 100_000 + i * 1000));
      await replays(`evt_f${String(i)}`, 2);
    }
    for (let i = 0; i < 4; i += 1)
      await waiting(ledger, `evt_x${String(i)}`, START_MS + 200_000 + i * 1000);
    const t = setup(ledger);
    const { result } = await t.run();
    expect(result.givenUp).toBe(0);
    expect(t.logs.map((l) => l.code)).toContain('replay_give_up_held');
  });
});
