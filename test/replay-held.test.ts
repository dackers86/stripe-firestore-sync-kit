import { describe, expect, it } from 'vitest';
import {
  createFirestoreEventLedger,
  createEventWorker,
  createMemoryEventLedger,
  createMemoryEventQueue,
  createQueuedEventReplay,
  requeueGivenUpEvents,
  type LogEntry,
} from '../src/index.js';
import { createFakeFirestore } from './support/fake-firestore.js';
import { eventBody } from './support/sign.js';

const START_MS = Date.parse('2026-11-20T12:00:00Z');
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const EVENT = JSON.parse(eventBody()) as Record<string, unknown>;

const record = (id: string, receivedMs: number) => ({
  id,
  type: 'customer.subscription.updated',
  receivedAt: new Date(receivedMs).toISOString(),
  expiresAt: new Date(receivedMs + 30 * DAY_MS).toISOString(),
});

describe.each([
  ['memory', () => createMemoryEventLedger()],
  ['firestore', () => createFirestoreEventLedger(createFakeFirestore())],
] as const)('records held at the replay limit in the %s ledger', (_name, make) => {
  function setup(healthy: () => boolean) {
    const ledger = make();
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
      events: { mode: 'test', retrieve: (id: string) => Promise.resolve({ ...EVENT, id }) },
      now: () => nowMs,
      log: (entry) => logs.push(entry),
    });
    /** One run of the replay, then every job it put on the queue is given to the worker. */
    const run = async () => {
      const result = await replay();
      for (let job = queue.take(); job !== undefined; job = queue.take()) {
        await worker(job).catch(() => undefined);
      }
      return result;
    };
    /** Receives `count` records long ago and uses up their five replays, as a worker fault of more than a day would. */
    const hold = async (count: number) => {
      const ids: string[] = [];
      for (let i = 0; i < count; i += 1) {
        const id = `evt_held_${String(i).padStart(3, '0')}`;
        ids.push(id);
        await ledger.reserve(record(id, START_MS + i));
        for (let attempt = 0; attempt < 5; attempt += 1) {
          await ledger.recordReplayAttempt(
            id,
            new Date(START_MS + attempt * HOUR_MS).toISOString(),
          );
        }
      }
      return ids;
    };
    /** The replays put on the queue for a record that is still queued (0 when it is not listed). */
    const attempts = async (id: string) =>
      (await ledger.findQueued('9999', 5000)).find((r) => r.id === id)?.replayAttempts ?? 0;
    const finished = async (ids: string[]) => {
      const out: string[] = [];
      for (const id of ids) if ((await ledger.status(id)) === 'applied') out.push(id);
      return out;
    };
    return { ledger, logs, run, hold, attempts, finished, setNow: (ms: number) => (nowMs = ms) };
  }

  it('lists records at the limit as given up and requeues them', async () => {
    const t = setup(() => true);
    const ids = await t.hold(5);
    expect((await t.ledger.findGivenUp(10)).map((r) => r.id)).toEqual(ids);
    expect(await t.ledger.requeueGivenUp(ids[0] as string)).toBe('requeued');
    expect((await t.ledger.findGivenUp(10)).map((r) => r.id)).toEqual(ids.slice(1));
  });

  it('recovers five held records once the worker is mended and they are requeued', async () => {
    let healthy = false;
    const t = setup(() => healthy);
    const ids = await t.hold(5);
    t.setNow(START_MS + 3 * DAY_MS);
    expect(await t.run()).toMatchObject({ givenUp: 0, held: 5 });
    healthy = true;
    expect(await requeueGivenUpEvents(t.ledger)).toMatchObject({ requeued: 5 });
    t.setNow(START_MS + 3 * DAY_MS + HOUR_MS);
    await t.run();
    expect(await t.finished(ids)).toEqual(ids);
  });

  it('replays a few of the oldest held records, once a day', async () => {
    const t = setup(() => false);
    const ids = await t.hold(8);
    t.setNow(START_MS + 3 * DAY_MS);
    const first = await t.run();
    expect(first).toMatchObject({ found: 8, enqueued: 3, givenUp: 0, held: 8 });
    expect(await t.attempts(ids[0] as string)).toBe(5);
    expect(await t.attempts(ids[7] as string)).toBe(5);
    t.setNow(START_MS + 3 * DAY_MS + 2 * HOUR_MS);
    expect(await t.run()).toMatchObject({ found: 0, enqueued: 0 });
    t.setNow(START_MS + 4 * DAY_MS + HOUR_MS);
    expect(await t.run()).toMatchObject({ found: 8, enqueued: 3, givenUp: 0 });
  });

  it('finishes a held record that is replayed after the worker is mended', async () => {
    let healthy = false;
    const t = setup(() => healthy);
    const ids = await t.hold(6);
    healthy = true;
    t.setNow(START_MS + 3 * DAY_MS);
    await t.run();
    expect(await t.finished(ids)).toEqual(ids.slice(0, 3));
  });

  it('does not let 100 held records keep a new event from being replayed', async () => {
    const t = setup(() => false);
    await t.hold(105);
    t.setNow(START_MS + 3 * DAY_MS);
    await t.ledger.reserve(record('evt_new', START_MS + 2 * DAY_MS));
    const enqueuedNew: boolean[] = [];
    for (let i = 0; i < 3; i += 1) {
      t.setNow(START_MS + 3 * DAY_MS + i * HOUR_MS);
      await t.run();
      enqueuedNew.push((await t.attempts('evt_new')) > 0);
    }
    expect(enqueuedNew).toEqual([false, true, true]);
    expect(t.logs.filter((l) => l.code === 'replay_given_up')).toEqual([]);
  });

  /** Receives `count` younger records and replays each of them `attempts` times, the last a day ago. */
  async function young(t: ReturnType<typeof setup>, count: number, attempts: number) {
    for (let i = 0; i < count; i += 1) {
      const id = `evt_young_${String(i).padStart(3, '0')}`;
      await t.ledger.reserve(record(id, START_MS + 2 * DAY_MS + i));
      for (let n = 0; n < attempts; n += 1) {
        await t.ledger.recordReplayAttempt(id, new Date(START_MS + 2 * DAY_MS).toISOString());
      }
    }
  }

  it('holds old records, not gives them up, while younger records that were replayed are still failing', async () => {
    const t = setup(() => false);
    const ids = await t.hold(5);
    await young(t, 60, 2);
    t.setNow(START_MS + 3 * DAY_MS);
    expect(await t.run()).toMatchObject({ givenUp: 0, held: 5 });
    expect(t.logs.filter((l) => l.code === 'replay_give_up_held')).toHaveLength(1);
    expect((await t.ledger.findGivenUp(100)).map((r) => r.id)).toEqual(ids);
    expect(await t.attempts(ids[0] as string)).toBe(5);
  });

  it('still gives up a few records that keep failing when younger records were never replayed', async () => {
    const t = setup(() => true);
    const ids = await t.hold(5);
    await young(t, 30, 0);
    t.setNow(START_MS + 3 * DAY_MS);
    expect(await t.run()).toMatchObject({ givenUp: 5, held: 0 });
    expect(await t.attempts(ids[0] as string)).toBe(0);
  });
});
