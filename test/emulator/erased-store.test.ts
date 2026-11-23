import { describe, expect, it } from 'vitest';
import { createFirestoreErasedStore } from '../../src/erasure/erased-firestore-store.js';
import { emulatorDb, uniqueCollection } from './support.js';

const KEY = 'k'.repeat(32);

describe('the Firestore erased-user store on the emulator', () => {
  it('remembers a mark through a second instance, keeps users apart and clears by a flag', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('erased');
    const store = createFirestoreErasedStore(db, { collection, key: KEY, now: () => 9 });
    await store.mark('auth0|1');
    const restarted = createFirestoreErasedStore(db, { collection, key: KEY });
    expect(await restarted.isErased('auth0|1')).toBe(true);
    expect(await restarted.isErased('auth0|2')).toBe(false);
    await restarted.clear('auth0|1');
    expect(await store.isErased('auth0|1')).toBe(false);
    expect((await db.collection(collection).get()).size).toBe(1); // nothing was deleted
  });

  it('holds only the flag and the time, never the user id', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('erased');
    await createFirestoreErasedStore(db, { collection, key: KEY, now: () => 9 }).mark(
      'someone@example.test',
    );
    const docs = (await db.collection(collection).get()).docs;
    expect(docs[0]?.data()).toEqual({ erased: true, changedAt: 9 });
    expect(docs[0]?.id).not.toContain('someone');
  });
});
