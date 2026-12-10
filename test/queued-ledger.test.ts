import { describe, expect, it } from 'vitest';
import { createFirestoreEventLedger, createMemoryEventLedger } from '../src/index.js';
import { QUEUED_SCAN_LIMIT } from '../src/webhook/firestore-ledger.js';
import { createFakeFirestore } from './support/fake-firestore.js';

const START_MS = Date.parse('2026-11-20T12:00:00Z');
const HOUR_MS = 3_600_000;

const record = (id: string, receivedMs: number) => ({
  id,
  type: 'customer.subscription.updated',
  receivedAt: new Date(receivedMs).toISOString(),
  expiresAt: new Date(receivedMs + 30 * 24 * HOUR_MS).toISOString(),
});

const LEDGERS = {
  memory: () => createMemoryEventLedger(),
  firestore: () => createFirestoreEventLedger(createFakeFirestore()),
};

describe.each(Object.entries(LEDGERS))('the queued records of the %s ledger', (_name, make) => {
  it('lists records still queued that were received before the time, up to the limit', async () => {
    const ledger = make();
    await ledger.reserve(record('evt_old', START_MS));
    await ledger.reserve(record('evt_done', START_MS));
    await ledger.complete('evt_done', 'applied');
    await ledger.reserve(record('evt_young', START_MS + 2 * HOUR_MS));
    const before = new Date(START_MS + HOUR_MS).toISOString();
    expect(await ledger.findQueued(before, 10)).toEqual([
      {
        id: 'evt_old',
        type: 'customer.subscription.updated',
        receivedAt: record('evt_old', START_MS).receivedAt,
      },
    ]);
    expect(await ledger.findQueued(before, 0)).toEqual([]);
  });

  it('lists the oldest records first', async () => {
    const ledger = make();
    await ledger.reserve(record('evt_b', START_MS + 2_000));
    await ledger.reserve(record('evt_a', START_MS + 1_000));
    await ledger.reserve(record('evt_c', START_MS + 3_000));
    const before = new Date(START_MS + HOUR_MS).toISOString();
    expect((await ledger.findQueued(before, 2)).map((r) => r.id)).toEqual(['evt_a', 'evt_b']);
  });

  it('reaches the oldest records among more than one scan page of queued ones', async () => {
    const ledger = make();
    // The ids sort the other way round to the times, so the oldest records are the last ones a scan in id order reaches.
    const total = QUEUED_SCAN_LIMIT * 2 + 5;
    for (let i = 0; i < total; i += 1)
      await ledger.reserve(
        record(`evt_${String(total - i).padStart(5, '0')}`, START_MS + i * 1000),
      );
    const before = new Date(START_MS + 365 * 24 * HOUR_MS).toISOString();
    const found = await ledger.findQueued(before, 3);
    expect(found.map((r) => r.id)).toEqual([
      `evt_${String(total).padStart(5, '0')}`,
      `evt_${String(total - 1).padStart(5, '0')}`,
      `evt_${String(total - 2).padStart(5, '0')}`,
    ]);
    expect(await ledger.findQueued(before, 1000)).toHaveLength(1000);
  });
});
