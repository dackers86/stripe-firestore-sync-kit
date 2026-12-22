import { describe, expect, it } from 'vitest';
import { createFirestoreEventLedger, createMemoryEventLedger } from '../src/index.js';
import { QUEUED_SCAN_LIMIT } from '../src/webhook/firestore-ledger.js';
import { REPLAY_ATTEMPT_LIMIT, REPLAY_FAILURE_LIMIT } from '../src/webhook/ledger.js';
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

  it('answers exactly the limit when the queued records are one more than the limit, across a page boundary', async () => {
    const ledger = make();
    // limit + 1 records: the limit is one scan page, so the extra record starts a second page and is the newest, so it is the one left out.
    const limit = QUEUED_SCAN_LIMIT;
    const total = limit + 1;
    const id = (i: number) => `evt_${String(i).padStart(5, '0')}`;
    for (let i = 0; i < total; i += 1) await ledger.reserve(record(id(i), START_MS + i * 1000));
    const before = new Date(START_MS + 365 * 24 * HOUR_MS).toISOString();
    const found = (await ledger.findQueued(before, limit)).map((r) => r.id);
    expect(found).toHaveLength(limit);
    expect(found[0]).toBe(id(0));
    expect(found.at(-1)).toBe(id(limit - 1));
    expect(found).not.toContain(id(total - 1));
    expect(await ledger.findQueued(before, total)).toHaveLength(total);
  });
});

const BEFORE = new Date(START_MS + HOUR_MS).toISOString();

describe.each([
  [
    'memory',
    () => {
      const ledger = createMemoryEventLedger();
      return {
        ledger,
        read: (id: string): Record<string, unknown> | undefined => ledger.get(id),
      };
    },
  ],
  [
    'firestore',
    () => {
      const db = createFakeFirestore();
      return {
        ledger: createFirestoreEventLedger(db),
        read: (id: string) => db.docs.get(`stripeEvents/${id}`),
      };
    },
  ],
])('the replay failures of a queued record of the %s ledger', (_name, make) => {
  it('gives a record up after five failed replays, and keeps it queued', async () => {
    expect(REPLAY_FAILURE_LIMIT).toBe(5);
    const { ledger, read } = make();
    await ledger.reserve(record('evt_stuck', START_MS));
    await ledger.reserve(record('evt_fine', START_MS + 1000));
    for (let failures = 1; failures <= 4; failures += 1) {
      expect(await ledger.recordReplayFailure('evt_stuck', 'StripeAPIError')).toEqual({
        status: 'recorded',
        failures,
      });
      expect((await ledger.findQueued(BEFORE, 10)).map((r) => r.id)).toEqual([
        'evt_stuck',
        'evt_fine',
      ]);
    }
    expect(await ledger.recordReplayFailure('evt_stuck', 'StripeAPIError')).toEqual({
      status: 'recorded',
      failures: 5,
    });
    expect((await ledger.findQueued(BEFORE, 10)).map((r) => r.id)).toEqual(['evt_fine']);
    expect(await ledger.status('evt_stuck')).toBe('queued');
    expect(read('evt_stuck')).toMatchObject({
      outcome: 'queued',
      replayFailures: 5,
      replayLastError: 'StripeAPIError',
    });
    expect(read('evt_fine')).not.toHaveProperty('replayFailures');
    expect(read('evt_fine')).not.toHaveProperty('replayLastError');
  });

  it('lists a record that has none of the new fields, as before, and a worker can still finish a record at the limit', async () => {
    const { ledger, read } = make();
    await ledger.reserve(record('evt_old', START_MS));
    expect(read('evt_old')).not.toHaveProperty('replayFailures');
    expect((await ledger.findQueued(BEFORE, 10)).map((r) => r.id)).toEqual(['evt_old']);
    for (let i = 0; i < 5; i += 1) await ledger.recordReplayFailure('evt_old', 'Error');
    expect(await ledger.findQueued(BEFORE, 10)).toEqual([]);
    expect(await ledger.complete('evt_old', 'applied')).toBe('completed');
    expect(await ledger.status('evt_old')).toBe('applied');
    expect(read('evt_old')).toMatchObject({ outcome: 'applied', replayFailures: 5 });
  });

  it('counts the replays queued for a record, lists it once more after the fifth, and leaves it out after that', async () => {
    expect(REPLAY_ATTEMPT_LIMIT).toBe(5);
    const { ledger, read } = make();
    await ledger.reserve(record('evt_stuck', START_MS));
    await ledger.reserve(record('evt_fine', START_MS + 1000));
    for (let attempts = 1; attempts <= 5; attempts += 1) {
      expect(await ledger.recordReplayAttempt('evt_stuck')).toEqual({
        status: 'recorded',
        attempts,
      });
      expect((await ledger.findQueued(BEFORE, 10)).map((r) => r.id)).toEqual([
        'evt_stuck',
        'evt_fine',
      ]);
    }
    expect((await ledger.findQueued(BEFORE, 10))[0]).toMatchObject({ replayAttempts: 5 });
    expect(await ledger.recordReplayAttempt('evt_stuck')).toEqual({
      status: 'recorded',
      attempts: 6,
    });
    expect((await ledger.findQueued(BEFORE, 10)).map((r) => r.id)).toEqual(['evt_fine']);
    expect(await ledger.status('evt_stuck')).toBe('queued');
    expect(read('evt_stuck')).toMatchObject({ outcome: 'queued', replayAttempts: 6 });
    expect(read('evt_fine')).not.toHaveProperty('replayAttempts');
    expect(await ledger.complete('evt_stuck', 'applied')).toBe('completed');
  });

  it('counts no replay attempt for a record that is finished or unknown', async () => {
    const { ledger, read } = make();
    await ledger.reserve(record('evt_done', START_MS));
    await ledger.complete('evt_done', 'applied');
    expect(await ledger.recordReplayAttempt('evt_done')).toEqual({ status: 'already_done' });
    expect(await ledger.recordReplayAttempt('evt_none')).toEqual({ status: 'unknown' });
    expect(read('evt_done')).not.toHaveProperty('replayAttempts');
    expect(read('evt_none')).toBeUndefined();
  });

  it('records nothing for a record that is finished or unknown', async () => {
    const { ledger, read } = make();
    await ledger.reserve(record('evt_done', START_MS));
    await ledger.complete('evt_done', 'applied');
    expect(await ledger.recordReplayFailure('evt_done', 'Error')).toEqual({
      status: 'already_done',
    });
    expect(await ledger.recordReplayFailure('evt_none', 'Error')).toEqual({ status: 'unknown' });
    expect(read('evt_done')).not.toHaveProperty('replayFailures');
    expect(read('evt_none')).toBeUndefined();
  });

  it('keeps only an error class or code as the last error, never message text, an id or a payload', async () => {
    const { ledger, read } = make();
    await ledger.reserve(record('evt_a', START_MS));
    const stored = async (value: string) => {
      await ledger.recordReplayFailure('evt_a', value);
      return read('evt_a')?.['replayLastError'];
    };
    expect(await stored('StripeAPIError')).toBe('StripeAPIError');
    expect(await stored('resource_missing')).toBe('resource_missing');
    for (const text of [
      'No such event: evt_1Abc for cus_9 failed',
      'card 4242424242424242 declined',
      '{"id":"evt_1"}',
      'a'.repeat(61),
      '',
    ])
      expect(await stored(text), text).toBe('unknown');
    expect(read('evt_a')?.['replayFailures']).toBe(7);
  });
});
