import { describe, expect, it } from 'vitest';
import { createFirestoreSessionStore } from '../src/payments/firestore-session-store.js';
import type { SessionState } from '../src/payments/types.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';
import { apply } from './support/upsert.js';

const STATE: SessionState = {
  status: 'expired',
  mode: 'payment',
  firebaseUid: 'user_test_1',
  created: 1_798_765_000,
  expiresAt: 1_798_851_400,
  observedAt: 1_000,
};

describe('createFirestoreSessionStore', () => {
  it('writes the session under its id and answers written', async () => {
    const db = createFakePaymentDb();
    expect(await apply(createFirestoreSessionStore(db), 'cs_test_1', STATE)).toBe('written');
    expect(db.docs.get('stripeCheckoutSessions/cs_test_1')).toEqual({
      ...STATE,
      revision: expect.any(String) as unknown,
    });
  });

  it('writes the same state twice without changing it (repeat-safe)', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreSessionStore(db);
    await apply(store, 'cs_test_1', STATE);
    await apply(store, 'cs_test_1', STATE);
    expect(db.docs.size).toBe(1);
    expect(db.docs.get('stripeCheckoutSessions/cs_test_1')).toEqual({
      ...STATE,
      revision: expect.any(String) as unknown,
    });
  });

  it('writes only on the revision read before the fetch, whatever the times say', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreSessionStore(db);
    const first = await store.revision('cs_test_1');
    await apply(store, 'cs_test_1', { ...STATE, observedAt: 2_000 });
    const late = { ...STATE, observedAt: 9_000, mode: 'subscription' };
    expect(await store.apply('cs_test_1', late, first)).toBe('conflict');
    expect(db.docs.get('stripeCheckoutSessions/cs_test_1')?.['mode']).toBe('payment');
    expect(await apply(store, 'cs_test_1', { ...late, observedAt: 1 })).toBe('written');
  });

  it('writes complete over expired whatever the revision, and never replaces it with expired', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreSessionStore(db);
    await apply(store, 'cs_test_1', STATE);
    const complete: SessionState = { ...STATE, status: 'complete' };
    expect(await store.apply('cs_test_1', complete, 'earlier')).toBe('written');
    const expired = { ...STATE, observedAt: 5_000 };
    expect(await apply(store, 'cs_test_1', expired)).toBe('stale');
    expect(await store.apply('cs_test_1', expired, 'earlier')).toBe('stale');
    expect(db.docs.get('stripeCheckoutSessions/cs_test_1')?.['status']).toBe('complete');
  });

  it('lets the revision decide between two complete states, so an earlier fetch keeps later fields', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreSessionStore(db);
    const complete: SessionState = { ...STATE, status: 'complete' };
    await apply(store, 'cs_test_1', complete);
    const before = await store.revision('cs_test_1');
    // a later write whose other fields differ, as when what is known about its payment changes
    await apply(store, 'cs_test_1', { ...complete, expiresAt: 2_000_000_000 });
    expect(await store.apply('cs_test_1', { ...complete, observedAt: 9_000 }, before)).toBe(
      'conflict',
    );
    expect(db.docs.get('stripeCheckoutSessions/cs_test_1')?.['expiresAt']).toBe(2_000_000_000);
  });

  it('keeps fields it does not own', async () => {
    const db = createFakePaymentDb();
    db.docs.set('stripeCheckoutSessions/cs_test_1', { ...STATE, observedAt: 500, note: 'kept' });
    await apply(createFirestoreSessionStore(db), 'cs_test_1', STATE);
    expect(db.docs.get('stripeCheckoutSessions/cs_test_1')?.['note']).toBe('kept');
  });

  it('uses the collection it was given and refuses a bad collection, a bad id or a bad database', async () => {
    const db = createFakePaymentDb();
    await apply(createFirestoreSessionStore(db, { collection: 'sessions' }), 'cs_test_1', STATE);
    expect([...db.docs.keys()]).toEqual(['sessions/cs_test_1']);
    expect(() => createFirestoreSessionStore(db, { collection: '../x' })).toThrow(TypeError);
    await expect(createFirestoreSessionStore(db).apply('a/b', STATE, 'absent')).rejects.toThrow(
      TypeError,
    );
    await expect(createFirestoreSessionStore(db).revision('a/b')).rejects.toThrow(TypeError);
    expect(() => createFirestoreSessionStore({} as never)).toThrow(TypeError);
  });

  it('lets a failing commit reach the caller and writes nothing', async () => {
    const db = createFakePaymentDb();
    db.failNextCommit = new Error('store down');
    await expect(
      createFirestoreSessionStore(db).apply('cs_test_1', STATE, 'absent'),
    ).rejects.toThrow('store down');
    expect(db.docs.size).toBe(0);
  });
});
