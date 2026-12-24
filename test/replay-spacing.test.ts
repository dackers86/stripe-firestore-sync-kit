import { describe, expect, it } from 'vitest';
import {
  createFirestoreEventLedger,
  createEventWorker,
  createMemoryEventLedger,
  createMemoryEventQueue,
  createQueuedEventReplay,
  type LogEntry,
} from '../src/index.js';
import { createFakeFirestore } from './support/fake-firestore.js';
import { eventBody } from './support/sign.js';

const START_MS = Date.parse('2026-11-20T12:00:00Z');
const HOUR_MS = 3_600_000;
const EVENT = JSON.parse(eventBody()) as Record<string, unknown>;

const record = (id: string, receivedMs: number) => ({
  id,
  type: 'customer.subscription.updated',
  receivedAt: new Date(receivedMs).toISOString(),
  expiresAt: new Date(receivedMs + 30 * 24 * HOUR_MS).toISOString(),
});

const source = (ids: string[]) => ({
  mode: 'test' as const,
  retrieve: (id: string) =>
    ids.includes(id)
      ? Promise.resolve({ ...EVENT, id })
      : Promise.reject(Object.assign(new Error('missing'), { statusCode: 404 })),
});

function setup(ids: string[], healthy: () => boolean) {
  const ledger = createMemoryEventLedger();
  const queue = createMemoryEventQueue();
  const logs: LogEntry[] = [];
  let nowMs = START_MS;
  const worker = createEventWorker({
    ledger,
    handlers: {
      'customer.subscription.updated': () =>
        healthy() ? Promise.resolve() : Promise.reject(new Error('down')),
    },
  });
  const replay = createQueuedEventReplay({
    ledger,
    queue,
    events: source(ids),
    now: () => nowMs,
    log: (entry) => logs.push(entry),
  });
  /** Runs the replay once an hour for `hours` hours from the current time, letting the worker run every job it is given. */
  const hourly = async (hours: number) => {
    const totals = { enqueued: 0, givenUp: 0 };
    for (let i = 0; i < hours; i += 1) {
      nowMs += HOUR_MS;
      const result = await replay();
      totals.enqueued += result.enqueued;
      totals.givenUp += result.givenUp;
      for (let job = queue.take(); job !== undefined; job = queue.take()) {
        await worker(job).catch(() => undefined);
      }
    }
    return totals;
  };
  return { ledger, logs, hourly, at: () => nowMs, replay, setNow: (ms: number) => (nowMs = ms) };
}

describe('how far apart the replays of one record are', () => {
  it('does not give a record up when its handler fails for sixteen hours of hourly runs', async () => {
    const t = setup(['evt_a'], () => false);
    await t.ledger.reserve(record('evt_a', START_MS));
    const totals = await t.hourly(16);
    expect(totals.givenUp).toBe(0);
    expect(t.logs.filter((l) => l.code === 'replay_given_up')).toEqual([]);
    expect(t.ledger.get('evt_a')?.outcome).toBe('queued');
  });

  it('replays a record again one, two, four, eight and twenty-four hours after the one before', async () => {
    const t = setup(['evt_a'], () => false);
    await t.ledger.reserve(record('evt_a', START_MS));
    const when: number[] = [];
    for (let i = 0; i < 60; i += 1) {
      t.setNow(START_MS + (i + 2) * HOUR_MS);
      if ((await t.replay()).enqueued === 1) when.push(i + 2);
    }
    // First replay once the record is an hour old; then the gaps double.
    expect(when).toEqual([2, 3, 5, 9, 17]);
    expect(t.logs.filter((l) => l.code === 'replay_given_up')).toHaveLength(1);
  });

  it('gives the record up only after a full day without a further replay at the end', async () => {
    const t = setup(['evt_a'], () => false);
    await t.ledger.reserve(record('evt_a', START_MS));
    const totals = await t.hourly(40);
    expect(totals.givenUp).toBe(0);
    expect((await t.hourly(2)).givenUp).toBe(1);
    expect(t.ledger.get('evt_a')).toMatchObject({ outcome: 'queued', replayAttempts: 6 });
  });

  it('finishes a record that its handler can run again after a long fault', async () => {
    let healthy = false;
    const t = setup(['evt_a'], () => healthy);
    await t.ledger.reserve(record('evt_a', START_MS));
    await t.hourly(12);
    healthy = true;
    await t.hourly(10);
    expect(t.ledger.get('evt_a')?.outcome).toBe('applied');
  });
});

describe('a run where most of the listed records are at the replay limit', () => {
  it('gives none up, replays only the oldest few, and logs one fixed code', async () => {
    const ids = Array.from({ length: 8 }, (_unused, i) => `evt_${String(i)}`);
    const t = setup(ids, () => false);
    for (const [i, id] of ids.entries()) await t.ledger.reserve(record(id, START_MS + i));
    // Eight records that all fail, as when the worker itself is down: they all reach the limit together.
    await t.hourly(18);
    expect(ids.every((id) => t.ledger.get(id)?.replayAttempts === 5)).toBe(true);
    t.setNow(START_MS + 60 * HOUR_MS);
    expect(await t.replay()).toMatchObject({ found: 8, enqueued: 3, givenUp: 0, held: 8 });
    expect(t.logs.filter((l) => l.code === 'replay_give_up_held')).toEqual([
      { code: 'replay_give_up_held' },
    ]);
    expect(t.logs.filter((l) => l.code === 'replay_given_up')).toEqual([]);
    expect(ids.every((id) => t.ledger.get(id)?.replayAttempts === 5)).toBe(true);
  });

  it('still gives up a few records that keep failing while the rest are fine', async () => {
    const t = setup(['evt_bad'], () => false);
    await t.ledger.reserve(record('evt_bad', START_MS));
    await t.hourly(44);
    expect(t.logs.filter((l) => l.code === 'replay_given_up')).toHaveLength(1);
    expect(t.logs.filter((l) => l.code === 'replay_give_up_held')).toEqual([]);
  });
});

describe.each([
  ['memory', () => createMemoryEventLedger()],
  ['firestore', () => createFirestoreEventLedger(createFakeFirestore())],
] as const)('the time of the last replay in the %s ledger', (_name, make) => {
  it('keeps the time of the last replay, lists a record again only when it is due, and clears the time on a requeue', async () => {
    const ledger = make();
    await ledger.reserve(record('evt_a', START_MS));
    const before = new Date(START_MS + HOUR_MS).toISOString();
    const at = new Date(START_MS + 2 * HOUR_MS).toISOString();
    await ledger.recordReplayAttempt('evt_a', at);
    expect(await ledger.findQueued(before, 10, START_MS + 2.5 * HOUR_MS)).toEqual([]);
    expect(await ledger.findQueued(before, 10, START_MS + 3 * HOUR_MS)).toEqual([
      expect.objectContaining({ id: 'evt_a', replayAttempts: 1, replayLastAt: at }),
    ]);
    // Without a time to compare with, the ledger lists it, as it did before the spacing.
    expect(await ledger.findQueued(before, 10)).toHaveLength(1);
    // A time that is not a date is not kept.
    await ledger.recordReplayAttempt('evt_a', 'not a time');
    expect((await ledger.findQueued(before, 10))[0]?.replayLastAt).toBe(at);
  });
});
