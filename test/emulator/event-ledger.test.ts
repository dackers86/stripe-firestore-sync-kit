import { describe, expect, it } from 'vitest';
import { createFirestoreEventLedger } from '../../src/webhook/firestore-ledger.js';
import { emulatorDb, uniqueCollection } from './support.js';

const RECORD = {
  id: 'evt_test_1',
  type: 'customer.subscription.updated',
  receivedAt: '2026-11-20T12:00:00.000Z',
  expiresAt: '2026-12-20T12:00:00.000Z',
};

describe('the event ledger on the emulator', () => {
  it('reserves once as queued, completes once, and keeps nothing but identifiers and times', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('events');
    const ledger = createFirestoreEventLedger(db, { collection });
    expect(await ledger.reserve(RECORD)).toEqual({ status: 'new' });
    expect(await ledger.status('evt_test_1')).toBe('queued');
    expect(await ledger.reserve(RECORD)).toEqual({ status: 'known', outcome: 'queued' });
    expect(await ledger.complete('evt_test_1', 'skipped', 'no_user_id')).toBe('completed');
    expect(await ledger.complete('evt_test_1', 'applied')).toBe('already_done');
    expect(await ledger.reserve(RECORD)).toEqual({ status: 'known', outcome: 'skipped' });
    expect(await ledger.complete('evt_missing', 'applied')).toBe('unknown');
    const stored = (await db.collection(collection).doc('evt_test_1').get()).data();
    expect(Object.keys(stored ?? {}).sort()).toEqual([
      'expiresAt',
      'outcome',
      'receivedAt',
      'skipCode',
      'type',
    ]);
    expect(stored).toMatchObject({ outcome: 'skipped', skipCode: 'no_user_id', type: RECORD.type });
    expect((await db.collection(collection).get()).size).toBe(1);
  });

  it('makes one record, and one new, when two reserves for one event run at the same time', async () => {
    const db = emulatorDb();
    for (let round = 0; round < 3; round += 1) {
      const collection = uniqueCollection('events');
      const results = await Promise.all([
        createFirestoreEventLedger(db, { collection }).reserve(RECORD),
        createFirestoreEventLedger(db, { collection }).reserve(RECORD),
      ]);
      expect(
        results.filter((r) => r.status === 'new'),
        `round ${String(round)}`,
      ).toHaveLength(1);
      expect((await db.collection(collection).get()).size).toBe(1);
    }
  });

  it('lets two completions at the same time end with one completed and the record final', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('events');
    const ledger = createFirestoreEventLedger(db, { collection });
    await ledger.reserve(RECORD);
    const results = await Promise.all([
      ledger.complete('evt_test_1', 'applied'),
      ledger.complete('evt_test_1', 'applied'),
    ]);
    expect(results.filter((r) => r === 'completed')).toHaveLength(1);
    expect(await ledger.status('evt_test_1')).toBe('applied');
  });
});
