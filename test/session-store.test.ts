import { describe, expect, it } from 'vitest';
import { createFirestoreSessionStore } from '../src/payments/firestore-session-store.js';
import type { SessionState } from '../src/payments/types.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';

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
    expect(await createFirestoreSessionStore(db).apply('cs_test_1', STATE)).toBe('written');
    expect(db.docs.get('stripeCheckoutSessions/cs_test_1')).toEqual(STATE);
  });

  it('writes the same state twice without changing it (repeat-safe)', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreSessionStore(db);
    await store.apply('cs_test_1', STATE);
    await store.apply('cs_test_1', STATE);
    expect(db.docs.size).toBe(1);
    expect(db.docs.get('stripeCheckoutSessions/cs_test_1')).toEqual(STATE);
  });

  it('refuses to overwrite newer state with an older observation', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreSessionStore(db);
    await store.apply('cs_test_1', { ...STATE, observedAt: 2_000 });
    expect(
      await store.apply('cs_test_1', { ...STATE, observedAt: 1_500, mode: 'subscription' }),
    ).toBe('stale');
    expect(db.docs.get('stripeCheckoutSessions/cs_test_1')?.['mode']).toBe('payment');
  });

  it('never replaces a session that is recorded as complete with an expired one', async () => {
    const db = createFakePaymentDb();
    db.docs.set('stripeCheckoutSessions/cs_test_1', {
      ...STATE,
      status: 'complete',
      observedAt: 500,
    });
    expect(
      await createFirestoreSessionStore(db).apply('cs_test_1', { ...STATE, observedAt: 5_000 }),
    ).toBe('stale');
    expect(db.docs.get('stripeCheckoutSessions/cs_test_1')?.['status']).toBe('complete');
  });

  it('keeps fields it does not own', async () => {
    const db = createFakePaymentDb();
    db.docs.set('stripeCheckoutSessions/cs_test_1', { ...STATE, observedAt: 500, note: 'kept' });
    await createFirestoreSessionStore(db).apply('cs_test_1', STATE);
    expect(db.docs.get('stripeCheckoutSessions/cs_test_1')?.['note']).toBe('kept');
  });

  it('uses the collection it was given and refuses a bad collection, a bad id or a bad database', async () => {
    const db = createFakePaymentDb();
    await createFirestoreSessionStore(db, { collection: 'sessions' }).apply('cs_test_1', STATE);
    expect([...db.docs.keys()]).toEqual(['sessions/cs_test_1']);
    expect(() => createFirestoreSessionStore(db, { collection: '../x' })).toThrow(TypeError);
    await expect(createFirestoreSessionStore(db).apply('a/b', STATE)).rejects.toThrow(TypeError);
    expect(() => createFirestoreSessionStore({} as never)).toThrow(TypeError);
  });

  it('lets a failing commit reach the caller and writes nothing', async () => {
    const db = createFakePaymentDb();
    db.failNextCommit = new Error('store down');
    await expect(createFirestoreSessionStore(db).apply('cs_test_1', STATE)).rejects.toThrow(
      'store down',
    );
    expect(db.docs.size).toBe(0);
  });
});
