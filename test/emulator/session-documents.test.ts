import { describe, expect, it } from 'vitest';
import { createFirestoreSessionStore } from '../../src/payments/firestore-session-store.js';
import type { SessionState } from '../../src/payments/types.js';
import { emulatorDb, uniqueCollection } from './support.js';

const SESSION: SessionState = {
  status: 'expired',
  mode: 'payment',
  firebaseUid: 'user_test_1',
  created: 1_798_765_000,
  expiresAt: 1_798_851_400,
  observedAt: 1_000,
};

describe('Checkout session documents on the emulator', () => {
  it('records an expired session once and writes the same state again without a second document', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('sessions');
    const store = createFirestoreSessionStore(db, { collection });
    expect(await store.apply('cs_test_1', SESSION)).toBe('written');
    expect(await store.apply('cs_test_1', SESSION)).toBe('written');
    expect((await db.collection(collection).get()).size).toBe(1);
    expect((await db.collection(collection).doc('cs_test_1').get()).data()).toEqual(SESSION);
  });

  it('refuses an older observation and never replaces a completed session', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('sessions');
    const store = createFirestoreSessionStore(db, { collection });
    await store.apply('cs_test_1', { ...SESSION, observedAt: 2_000 });
    expect(
      await store.apply('cs_test_1', { ...SESSION, mode: 'subscription', observedAt: 1_500 }),
    ).toBe('stale');
    await db
      .collection(collection)
      .doc('cs_test_2')
      .set({ ...SESSION, status: 'complete', observedAt: 500 });
    expect(await store.apply('cs_test_2', { ...SESSION, observedAt: 5_000 })).toBe('stale');
    expect((await db.collection(collection).doc('cs_test_2').get()).data()).toMatchObject({
      status: 'complete',
    });
  });

  it('keeps fields it does not own', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('sessions');
    await db
      .collection(collection)
      .doc('cs_test_1')
      .set({ ...SESSION, observedAt: 500, note: 'kept' });
    await createFirestoreSessionStore(db, { collection }).apply('cs_test_1', SESSION);
    expect((await db.collection(collection).doc('cs_test_1').get()).data()).toMatchObject({
      note: 'kept',
      status: 'expired',
    });
  });
});
