import { describe, expect, it } from 'vitest';
import { createFirestoreSessionStore } from '../../src/payments/firestore-session-store.js';
import { createSessionHandlers } from '../../src/payments/session-handlers.js';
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

  it('ends in the newer state when a slow session handler with a clock far ahead overlaps a later one', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('sessions');
    let expiresAt = SESSION.expiresAt;
    let fetches = 0;
    let during: (() => Promise<unknown>) | undefined;
    const handlers = (offset: number) =>
      createSessionHandlers({
        erased: false,
        sessions: createFirestoreSessionStore(db, { collection }),
        now: () => Date.now() + offset,
        stripe: {
          checkout: {
            sessions: {
              retrieve: async (id) => {
                fetches += 1;
                const seen = expiresAt;
                const run = during;
                during = undefined;
                await run?.();
                return {
                  id,
                  status: 'expired',
                  mode: 'payment',
                  livemode: false,
                  created: SESSION.created,
                  expires_at: seen,
                  metadata: { firebaseUid: 'user_test_1' },
                };
              },
            },
          },
        },
      });
    const handle = (offset: number) =>
      handlers(offset)['checkout.session.expired']?.({
        id: 'evt_test_1',
        type: 'checkout.session.expired',
        livemode: false,
        data: { object: { id: 'cs_test_1' } },
      });
    await handle(0);
    during = async () => {
      expiresAt = SESSION.expiresAt + 100;
      await handle(0);
    };
    await handle(3_600_000);
    expect((await db.collection(collection).doc('cs_test_1').get()).data()).toMatchObject({
      status: 'expired',
      expiresAt: SESSION.expiresAt + 100,
    });
    expect(fetches).toBe(4); // the slow handler fetched again
  }, 60_000);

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
