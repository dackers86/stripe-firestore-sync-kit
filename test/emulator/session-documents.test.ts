import { describe, expect, it } from 'vitest';
import { createFirestoreSessionStore } from '../../src/payments/firestore-session-store.js';
import type { SessionState } from '../../src/payments/types.js';
import { emulatorDb, uniqueCollection } from './support.js';
import { apply } from '../support/upsert.js';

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
    expect(await apply(store, 'cs_test_1', SESSION)).toBe('written');
    expect(await apply(store, 'cs_test_1', SESSION)).toBe('written');
    expect((await db.collection(collection).get()).size).toBe(1);
    expect((await db.collection(collection).doc('cs_test_1').get()).data()).toEqual({
      ...SESSION,
      revision: expect.any(String) as unknown,
    });
  });

  it('refuses an earlier revision, never replaces a completed session with an expired one, and takes one of two complete writes', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('sessions');
    const store = createFirestoreSessionStore(db, { collection });
    const first = await store.revision('cs_test_1');
    await apply(store, 'cs_test_1', SESSION);
    expect(await store.apply('cs_test_1', { ...SESSION, observedAt: 9_000 }, first)).toBe(
      'conflict',
    );
    const complete: SessionState = { ...SESSION, status: 'complete' };
    expect(await store.apply('cs_test_1', complete, first)).toBe('written');
    expect(await apply(store, 'cs_test_1', SESSION)).toBe('stale');
    const revision = await store.revision('cs_test_1');
    const results = await Promise.all(
      [10, 20].map((expiresAt) => store.apply('cs_test_1', { ...complete, expiresAt }, revision)),
    );
    expect([...results].sort()).toEqual(['conflict', 'written']);
    expect((await db.collection(collection).doc('cs_test_1').get()).data()).toMatchObject({
      status: 'complete',
      expiresAt: [10, 20][results.indexOf('written')],
    });
  });

  it('keeps fields it does not own', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('sessions');
    await db
      .collection(collection)
      .doc('cs_test_1')
      .set({ ...SESSION, observedAt: 500, note: 'kept' });
    await apply(createFirestoreSessionStore(db, { collection }), 'cs_test_1', SESSION);
    expect((await db.collection(collection).doc('cs_test_1').get()).data()).toMatchObject({
      note: 'kept',
      status: 'expired',
    });
  });
});
