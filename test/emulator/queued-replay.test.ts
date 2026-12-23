import { describe, expect, it } from 'vitest';
import { createEventWorker } from '../../src/webhook/worker.js';
import {
  QUEUED_SCAN_LIMIT,
  createFirestoreEventLedger,
} from '../../src/webhook/firestore-ledger.js';
import { createMemoryEventQueue } from '../../src/webhook/queue.js';
import { createQueuedEventReplay } from '../../src/webhook/replay-queued.js';
import { emulatorDb, uniqueCollection } from './support.js';

const START_MS = Date.parse('2026-11-20T12:00:00Z');
const HOUR_MS = 3_600_000;

const record = (id: string, receivedMs: number) => ({
  id,
  type: 'customer.subscription.updated',
  receivedAt: new Date(receivedMs).toISOString(),
  expiresAt: new Date(receivedMs + 30 * 24 * HOUR_MS).toISOString(),
});

const event = (id: string) => ({
  id,
  object: 'event',
  type: 'customer.subscription.updated',
  livemode: false,
  created: Math.floor(START_MS / 1000),
  data: { object: { id: 'sub_test_0001', object: 'subscription' } },
});

describe('replaying queued records of the Firestore ledger on the emulator', () => {
  it('finds only old records still queued, and a replayed job completes its record', async () => {
    const db = emulatorDb();
    const ledger = createFirestoreEventLedger(db, { collection: uniqueCollection('events') });
    await ledger.reserve(record('evt_old', START_MS));
    await ledger.reserve(record('evt_done', START_MS));
    await ledger.complete('evt_done', 'skipped', 'no_user_id');
    await ledger.reserve(record('evt_young', START_MS + 2 * HOUR_MS));

    const before = new Date(START_MS + HOUR_MS).toISOString();
    expect(await ledger.findQueued(before, 10)).toEqual([
      {
        id: 'evt_old',
        type: 'customer.subscription.updated',
        receivedAt: record('evt_old', START_MS).receivedAt,
      },
    ]);

    const queue = createMemoryEventQueue();
    const replay = createQueuedEventReplay({
      ledger,
      queue,
      events: { mode: 'test', retrieve: (id: string) => Promise.resolve(event(id)) },
      now: () => START_MS + 90 * 60_000,
    });
    expect(await replay()).toMatchObject({ found: 1, enqueued: 1 });
    const worker = createEventWorker({
      ledger,
      handlers: { 'customer.subscription.updated': () => Promise.resolve() },
    });
    const job = queue.take();
    if (job === undefined) throw new Error('no job');
    expect(await worker(job)).toEqual({ status: 'done', outcome: 'applied' });
    expect(await ledger.status('evt_old')).toBe('applied');
    expect(await ledger.status('evt_young')).toBe('queued');
    expect(await ledger.findQueued(before, 10)).toEqual([]);
  });

  it('reaches the oldest queued records among more than one page of them', async () => {
    const db = emulatorDb();
    const ledger = createFirestoreEventLedger(db, { collection: uniqueCollection('events') });
    // The ids sort the other way round to the times, so a read in id order meets the oldest records last.
    const total = QUEUED_SCAN_LIMIT + 20;
    const ids = Array.from(
      { length: total },
      (_, i) => `evt_${String(total - i).padStart(5, '0')}`,
    );
    for (let from = 0; from < total; from += 100) {
      await Promise.all(
        ids
          .slice(from, from + 100)
          .map((id, i) => ledger.reserve(record(id, START_MS + (from + i) * 1000))),
      );
    }
    const before = new Date(START_MS + 365 * 24 * HOUR_MS).toISOString();
    expect((await ledger.findQueued(before, 3)).map((r) => r.id)).toEqual(ids.slice(0, 3));
  }, 60_000);

  it('leaves out a record after five failed replays, keeps it queued, and lists a record without the fields', async () => {
    const db = emulatorDb();
    const ledger = createFirestoreEventLedger(db, { collection: uniqueCollection('events') });
    await ledger.reserve(record('evt_stuck', START_MS));
    await ledger.reserve(record('evt_plain', START_MS + 1000));
    const before = new Date(START_MS + HOUR_MS).toISOString();
    for (let failures = 1; failures <= 4; failures += 1) {
      expect(await ledger.recordReplayFailure('evt_stuck', 'StripeAPIError')).toEqual({
        status: 'recorded',
        failures,
      });
      expect((await ledger.findQueued(before, 10)).map((r) => r.id)).toEqual([
        'evt_stuck',
        'evt_plain',
      ]);
    }
    await ledger.recordReplayFailure('evt_stuck', 'No such event: evt_1 for cus_2');
    expect((await ledger.findQueued(before, 10)).map((r) => r.id)).toEqual(['evt_plain']);
    expect(await ledger.status('evt_stuck')).toBe('queued');
    expect(await ledger.complete('evt_stuck', 'applied')).toBe('completed');
  });

  it('counts replays queued for a record, leaves it out after more than five, and keeps it queued', async () => {
    const db = emulatorDb();
    const ledger = createFirestoreEventLedger(db, { collection: uniqueCollection('events') });
    await ledger.reserve(record('evt_stuck', START_MS));
    await ledger.reserve(record('evt_plain', START_MS + 1000));
    const before = new Date(START_MS + HOUR_MS).toISOString();
    for (let attempts = 1; attempts <= 5; attempts += 1) {
      expect(await ledger.recordReplayAttempt('evt_stuck')).toEqual({
        status: 'recorded',
        attempts,
      });
      expect((await ledger.findQueued(before, 10)).map((r) => r.id)).toEqual([
        'evt_stuck',
        'evt_plain',
      ]);
    }
    expect(await ledger.recordReplayAttempt('evt_stuck')).toEqual({
      status: 'recorded',
      attempts: 6,
    });
    expect((await ledger.findQueued(before, 10)).map((r) => r.id)).toEqual(['evt_plain']);
    expect(await ledger.status('evt_stuck')).toBe('queued');
  });

  it('gives up a record whose handler always fails and then replays the newer record', async () => {
    const db = emulatorDb();
    const ledger = createFirestoreEventLedger(db, { collection: uniqueCollection('events') });
    await ledger.reserve(record('evt_always_fails', START_MS));
    await ledger.reserve(record('evt_newer', START_MS + 1000));
    const queue = createMemoryEventQueue();
    const worker = createEventWorker({
      ledger,
      handlers: {
        'customer.subscription.updated': (e) =>
          e.id === 'evt_always_fails' ? Promise.reject(new Error('down')) : Promise.resolve(),
      },
    });
    const logs: string[] = [];
    // Each run is a day after the one before, so a record is always due again.
    let nowMs = START_MS + 2 * HOUR_MS;
    const replay = createQueuedEventReplay({
      ledger,
      queue,
      events: {
        retrieve: (id: string) => Promise.resolve(event(id)),
      },
      maxEvents: 1,
      now: () => nowMs,
      log: (entry) => logs.push(entry.code),
    });
    for (let run = 1; run <= 7; run += 1) {
      nowMs += 24 * HOUR_MS;
      await replay();
      for (let job = queue.take(); job !== undefined; job = queue.take())
        await worker(job).catch(() => undefined);
    }
    expect(logs.filter((code) => code === 'replay_given_up')).toHaveLength(1);
    expect(await ledger.status('evt_always_fails')).toBe('queued');
    expect(await ledger.status('evt_newer')).toBe('applied');
  });

  it('keeps the time of a replay, lists a record again when it is due, and lists and requeues given-up records', async () => {
    const db = emulatorDb();
    const ledger = createFirestoreEventLedger(db, { collection: uniqueCollection('events') });
    await ledger.reserve(record('evt_a', START_MS));
    await ledger.reserve(record('evt_b', START_MS + 1000));
    const before = new Date(START_MS + HOUR_MS).toISOString();
    const at = new Date(START_MS + 2 * HOUR_MS).toISOString();
    await ledger.recordReplayAttempt('evt_a', at);
    expect(
      (await ledger.findQueued(before, 10, START_MS + 2.5 * HOUR_MS)).map((r) => r.id),
    ).toEqual(['evt_b']);
    expect((await ledger.findQueued(before, 10, START_MS + 3 * HOUR_MS)).map((r) => r.id)).toEqual([
      'evt_a',
      'evt_b',
    ]);
    for (let i = 0; i < 6; i += 1) await ledger.recordReplayAttempt('evt_a', at);
    expect((await ledger.findGivenUp(10)).map((r) => r.id)).toEqual(['evt_a']);
    expect(await ledger.requeueGivenUp('evt_a')).toBe('requeued');
    expect(await ledger.findGivenUp(10)).toEqual([]);
    expect((await ledger.findQueued(before, 10)).map((r) => r.id)).toEqual(['evt_a', 'evt_b']);
    expect(await ledger.status('evt_a')).toBe('queued');
  });
});
