import { describe, expect, it } from 'vitest';
import {
  createFirestoreEventLedger,
  createMemoryEventLedger,
  requeueGivenUpEvents,
} from '../src/index.js';
import { createFakeFirestore } from './support/fake-firestore.js';

const START_MS = Date.parse('2026-11-20T12:00:00Z');
const HOUR_MS = 3_600_000;

const record = (id: string, receivedMs: number) => ({
  id,
  type: 'customer.subscription.updated',
  receivedAt: new Date(receivedMs).toISOString(),
  expiresAt: new Date(receivedMs + 30 * 24 * HOUR_MS).toISOString(),
});

describe.each([
  ['memory', () => createMemoryEventLedger()],
  ['firestore', () => createFirestoreEventLedger(createFakeFirestore())],
] as const)('given-up records of the %s ledger', (_name, make) => {
  async function givenUpLedger() {
    const ledger = make();
    await ledger.reserve(record('evt_failed', START_MS));
    await ledger.reserve(record('evt_replayed', START_MS + 1000));
    await ledger.reserve(record('evt_fine', START_MS + 2000));
    await ledger.reserve(record('evt_done', START_MS + 3000));
    for (let i = 0; i < 5; i += 1)
      await ledger.recordReplayFailure('evt_failed', 'resource_missing');
    for (let i = 0; i < 6; i += 1) await ledger.recordReplayAttempt('evt_replayed');
    await ledger.complete('evt_done', 'applied');
    return ledger;
  }

  it('lists the given-up records, oldest first, with their counts and no other record', async () => {
    const ledger = await givenUpLedger();
    expect(await ledger.findGivenUp(10)).toEqual([
      {
        id: 'evt_failed',
        type: 'customer.subscription.updated',
        receivedAt: record('evt_failed', START_MS).receivedAt,
        replayFailures: 5,
        replayAttempts: 0,
        replayLastError: 'resource_missing',
      },
      {
        id: 'evt_replayed',
        type: 'customer.subscription.updated',
        receivedAt: record('evt_replayed', START_MS + 1000).receivedAt,
        replayFailures: 0,
        replayAttempts: 6,
      },
    ]);
    expect(await ledger.findGivenUp(1)).toHaveLength(1);
    expect(await ledger.findGivenUp(0)).toEqual([]);
  });

  it('requeues them all in one call, so the next listing has them again as new records', async () => {
    const ledger = await givenUpLedger();
    const before = new Date(START_MS + HOUR_MS).toISOString();
    expect((await ledger.findQueued(before, 10)).map((r) => r.id)).toEqual(['evt_fine']);
    expect(await requeueGivenUpEvents(ledger)).toEqual({ found: 2, requeued: 2, skipped: 0 });
    expect(await ledger.findGivenUp(10)).toEqual([]);
    expect((await ledger.findQueued(before, 10)).map((r) => r.id)).toEqual([
      'evt_failed',
      'evt_replayed',
      'evt_fine',
    ]);
    expect(await ledger.status('evt_failed')).toBe('queued');
  });

  it('leaves a record that is not given up, finished or unknown as it is', async () => {
    const ledger = await givenUpLedger();
    expect(await ledger.requeueGivenUp('evt_fine')).toBe('not_given_up');
    expect(await ledger.requeueGivenUp('evt_done')).toBe('not_given_up');
    expect(await ledger.requeueGivenUp('evt_none')).toBe('unknown');
    await expect(requeueGivenUpEvents(ledger, { maxEvents: 0 })).rejects.toThrow(RangeError);
    expect(await requeueGivenUpEvents(ledger, { maxEvents: 1 })).toEqual({
      found: 1,
      requeued: 1,
      skipped: 0,
    });
    expect((await ledger.findGivenUp(10)).map((r) => r.id)).toEqual(['evt_replayed']);
  });
});
