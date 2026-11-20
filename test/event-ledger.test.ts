import { describe, expect, it } from 'vitest';
import {
  createFirestoreEventLedger,
  createMemoryEventLedger,
  type EventLedger,
} from '../src/index.js';
import { createFakeFirestore } from './support/fake-firestore.js';

const RECORD = {
  id: 'evt_test_1',
  type: 'customer.subscription.updated',
  receivedAt: '2026-11-20T12:00:00.000Z',
  expiresAt: '2026-12-20T12:00:00.000Z',
};

describe.each(['memory', 'firestore'] as const)('the %s event ledger', (kind) => {
  const make = (): {
    ledger: EventLedger;
    read: (id: string) => Record<string, unknown> | undefined;
  } => {
    if (kind === 'memory') {
      const ledger = createMemoryEventLedger();
      return { ledger, read: (id) => ledger.get(id) as Record<string, unknown> | undefined };
    }
    const db = createFakeFirestore();
    return {
      ledger: createFirestoreEventLedger(db),
      read: (id) => db.docs.get(`stripeEvents/${id}`),
    };
  };

  it('reserves an event once as queued and tells a repeat what the record is now', async () => {
    const { ledger } = make();
    expect(await ledger.status('evt_test_1')).toBeUndefined();
    expect(await ledger.reserve(RECORD)).toEqual({ status: 'new' });
    expect(await ledger.status('evt_test_1')).toBe('queued');
    expect(await ledger.reserve(RECORD)).toEqual({ status: 'known', outcome: 'queued' });
  });

  it('completes a queued record once, keeps the skip code, and answers already_done or unknown otherwise', async () => {
    const { ledger, read } = make();
    await ledger.reserve(RECORD);
    expect(await ledger.complete('evt_test_1', 'skipped', 'no_user_id')).toBe('completed');
    expect(await ledger.complete('evt_test_1', 'applied')).toBe('already_done');
    expect(await ledger.status('evt_test_1')).toBe('skipped');
    expect(await ledger.reserve(RECORD)).toEqual({ status: 'known', outcome: 'skipped' });
    expect(read('evt_test_1')).toMatchObject({ outcome: 'skipped', skipCode: 'no_user_id' });
    expect(await ledger.complete('evt_missing', 'applied')).toBe('unknown');
  });

  it('keeps only identifiers, the outcome and times: never an event body', async () => {
    const { ledger, read } = make();
    await ledger.reserve({ ...RECORD, body: { email: 'a@example.test' } } as never);
    await ledger.complete('evt_test_1', 'applied');
    expect(Object.keys(read('evt_test_1') ?? {}).sort()).toEqual(
      kind === 'memory'
        ? ['expiresAt', 'id', 'outcome', 'receivedAt', 'type']
        : ['expiresAt', 'outcome', 'receivedAt', 'type'],
    );
    expect(JSON.stringify(read('evt_test_1'))).not.toContain('example.test');
  });

  it('makes one record when two reserves for one event run at the same time', async () => {
    const { ledger } = make();
    const results = await Promise.all([ledger.reserve(RECORD), ledger.reserve(RECORD)]);
    expect(results.map((r) => r.status).sort()).toEqual(['known', 'new']);
  });
});

describe('the Firestore event ledger', () => {
  it('uses the collection it is given, one document per event, and refuses a bad database or collection', async () => {
    const db = createFakeFirestore();
    const ledger = createFirestoreEventLedger(db, { collection: 'myEvents' });
    await ledger.reserve(RECORD);
    await ledger.reserve(RECORD);
    expect([...db.docs.keys()]).toEqual(['myEvents/evt_test_1']);
    expect(db.docs.get('myEvents/evt_test_1')?.['expiresAt']).toEqual(new Date(RECORD.expiresAt));
    expect(() => createFirestoreEventLedger({} as never)).toThrow(TypeError);
    expect(() => createFirestoreEventLedger(db, { collection: 'a/b' })).toThrow(TypeError);
  });

  it('reads a record that has no usable outcome (one written by the inline store before the outcome existed) as applied', async () => {
    const db = createFakeFirestore();
    for (const outcome of [undefined, 'something else', 7]) {
      db.docs.set('stripeEvents/evt_test_old', {
        type: 'x',
        ...(outcome === undefined ? {} : { outcome }),
      });
      const ledger = createFirestoreEventLedger(db);
      expect(await ledger.status('evt_test_old')).toBe('applied');
      expect(await ledger.reserve({ ...RECORD, id: 'evt_test_old' })).toEqual({
        status: 'known',
        outcome: 'applied',
      });
      expect(await ledger.complete('evt_test_old', 'skipped')).toBe('already_done');
    }
  });

  it('ignores a skip code that is not a plain code', async () => {
    const db = createFakeFirestore();
    const ledger = createFirestoreEventLedger(db);
    await ledger.reserve(RECORD);
    await ledger.complete('evt_test_1', 'skipped', 'Not A Code!');
    expect(Object.keys(db.docs.get('stripeEvents/evt_test_1') ?? {})).not.toContain('skipCode');
  });
});
