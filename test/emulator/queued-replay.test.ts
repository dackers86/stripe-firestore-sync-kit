import { describe, expect, it } from 'vitest';
import { createEventWorker } from '../../src/webhook/worker.js';
import { createFirestoreEventLedger } from '../../src/webhook/firestore-ledger.js';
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
});
