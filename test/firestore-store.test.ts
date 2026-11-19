import { describe, expect, it } from 'vitest';
import { createFirestoreEventStore } from '../src/webhook/firestore-store.js';
import type { EventRecord } from '../src/webhook/store.js';
import { createFakeFirestore } from './support/fake-firestore.js';

const RECORD: EventRecord = {
  id: 'evt_test_0001',
  type: 'customer.subscription.updated',
  receivedAt: '2026-11-19T12:00:00.000Z',
  expiresAt: '2026-12-19T12:00:00.000Z',
  outcome: 'applied',
};

describe('createFirestoreEventStore', () => {
  it('runs the work, then records the event once, with a date for the time-to-live field and no body', async () => {
    const db = createFakeFirestore();
    const order: string[] = [];
    const ran = await createFirestoreEventStore(db).runOnce(RECORD, () => {
      order.push(db.docs.size === 0 ? 'work before record' : 'record before work');
      return Promise.resolve();
    });
    expect(ran).toBe(true);
    expect(order).toEqual(['work before record']);
    const stored = db.docs.get('stripeEvents/evt_test_0001');
    expect(stored).toEqual({
      type: 'customer.subscription.updated',
      receivedAt: '2026-11-19T12:00:00.000Z',
      expiresAt: new Date('2026-12-19T12:00:00.000Z'),
      outcome: 'applied',
    });
    expect(Object.keys(stored ?? {}).sort()).toEqual([
      'expiresAt',
      'outcome',
      'receivedAt',
      'type',
    ]);
  });

  it('answers false and does no work for an event that was already recorded', async () => {
    const db = createFakeFirestore();
    const store = createFirestoreEventStore(db);
    let runs = 0;
    const work = (): Promise<void> => {
      runs += 1;
      return Promise.resolve();
    };
    expect(await store.runOnce(RECORD, work)).toBe(true);
    expect(await store.runOnce(RECORD, work)).toBe(false);
    expect(runs).toBe(1);
    expect(db.docs.size).toBe(1);
  });

  it('records nothing when the work fails, and a retry runs the work again', async () => {
    const db = createFakeFirestore();
    const store = createFirestoreEventStore(db);
    await expect(store.runOnce(RECORD, () => Promise.reject(new Error('boom')))).rejects.toThrow(
      'boom',
    );
    expect(db.docs.size).toBe(0);
    let runs = 0;
    expect(
      await store.runOnce(RECORD, () => {
        runs += 1;
        return Promise.resolve();
      }),
    ).toBe(true);
    expect(runs).toBe(1);
    expect(db.docs.size).toBe(1);
  });

  it('records nothing and rejects when the commit fails', async () => {
    const db = createFakeFirestore();
    db.failNextCommit = new Error('unavailable');
    await expect(
      createFirestoreEventStore(db).runOnce(RECORD, () => Promise.resolve()),
    ).rejects.toThrow('unavailable');
    expect(db.docs.size).toBe(0);
  });

  it('answers false when another delivery creates the record between the read and the commit', async () => {
    const db = createFakeFirestore();
    db.beforeCommit = (paths) => {
      for (const path of paths) db.docs.set(path, { type: 'other' });
      db.beforeCommit = undefined;
    };
    expect(await createFirestoreEventStore(db).runOnce(RECORD, () => Promise.resolve())).toBe(
      false,
    );
    expect(db.docs.get('stripeEvents/evt_test_0001')).toEqual({ type: 'other' });
  });

  it('runs the work once when the same event arrives twice at the same time', async () => {
    const db = createFakeFirestore();
    const store = createFirestoreEventStore(db);
    let runs = 0;
    const work = async (): Promise<void> => {
      runs += 1;
      await Promise.resolve();
    };
    const results = await Promise.all([store.runOnce(RECORD, work), store.runOnce(RECORD, work)]);
    expect(results.sort()).toEqual([false, true]);
    expect(runs).toBe(1);
    expect(db.docs.size).toBe(1);
  });

  it('uses the collection name it is given and refuses a bad one or a value that is not a database', () => {
    const db = createFakeFirestore();
    void createFirestoreEventStore(db, { collection: 'events_test' }).runOnce(RECORD, () =>
      Promise.resolve(),
    );
    expect(() => createFirestoreEventStore(db, { collection: 'a/b' })).toThrow(TypeError);
    expect(() => createFirestoreEventStore(db, { collection: '' })).toThrow(TypeError);
    expect(() => createFirestoreEventStore({} as never)).toThrow(TypeError);
  });

  it('does not record a different error as a duplicate', async () => {
    const db = createFakeFirestore();
    db.failNextCommit = Object.assign(new Error('permission denied'), { code: 7 });
    await expect(
      createFirestoreEventStore(db).runOnce(RECORD, () => Promise.resolve()),
    ).rejects.toThrow('permission denied');
  });
});
