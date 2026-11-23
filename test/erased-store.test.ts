import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createFirestoreErasedStore } from '../src/erasure/erased-firestore-store.js';
import { createMemoryErasedStore } from '../src/erasure/erased-memory-store.js';
import type { ErasedUserStore } from '../src/erasure/erased-types.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';

const KEY = 'k'.repeat(32);
const OLD_KEY = 'o'.repeat(32);

const kinds: [string, () => ErasedUserStore][] = [
  ['memory', () => createMemoryErasedStore()],
  ['Firestore (fake)', () => createFirestoreErasedStore(createFakePaymentDb(), { key: KEY })],
];

describe.each(kinds)('the %s erased-user store', (_name, make) => {
  it('knows no user until one is marked, and remembers a mark', async () => {
    const store = make();
    expect(await store.isErased('user_1')).toBe(false);
    await store.mark('user_1');
    expect(await store.isErased('user_1')).toBe(true);
    expect(await store.isErased('user_2')).toBe(false);
  });

  it('marks twice without harm, and keeps ids with odd characters apart', async () => {
    const store = make();
    await store.mark('auth0|1');
    await store.mark('auth0|1');
    expect(await store.isErased('auth0|1')).toBe(true);
    expect(await store.isErased('auth0|2')).toBe(false);
    expect(await store.isErased('a/b')).toBe(false);
  });

  it('forgets a mark on clear, so a new user with a reused id is served, and a repeat clear is harmless', async () => {
    const store = make();
    await store.mark('user_1');
    await store.clear('user_1');
    await store.clear('user_1');
    expect(await store.isErased('user_1')).toBe(false);
    await store.mark('user_1');
    expect(await store.isErased('user_1')).toBe(true);
  });
});

describe('createFirestoreErasedStore', () => {
  it('keeps one document per user under a keyed hash of the id, with the state and the time and no user id', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreErasedStore(db, { key: KEY, now: () => 4_000 });
    await store.mark('user/odd id');
    const keyed = createHmac('sha256', KEY).update('user/odd id').digest('hex');
    expect([...db.docs.keys()]).toEqual([`stripeErasedUsers/${keyed}`]);
    expect(keyed).not.toBe(createHash('sha256').update('user/odd id').digest('hex')); // not a plain hash that could be guessed
    expect([...db.docs.values()][0]).toEqual({ erased: true, changedAt: 4_000 });
    await store.clear('user/odd id');
    expect([...db.docs.values()][0]).toEqual({ erased: false, changedAt: 4_000 }); // the flag is set to false: nothing is deleted
  });

  it('gives a different document to the same user under another key, so a mark cannot be found without the key', async () => {
    const db = createFakePaymentDb();
    await createFirestoreErasedStore(db, { key: KEY }).mark('user_1');
    expect(await createFirestoreErasedStore(db, { key: OLD_KEY }).isErased('user_1')).toBe(false);
    expect(await createFirestoreErasedStore(db, { key: KEY }).isErased('user_1')).toBe(true);
  });

  it('keeps the marks of an old key working after rotation, and writes them again under the new key when it sees one', async () => {
    const db = createFakePaymentDb();
    await createFirestoreErasedStore(db, { key: OLD_KEY }).mark('user_1');
    const rotated = createFirestoreErasedStore(db, { key: KEY, previousKeys: [OLD_KEY] });
    expect(await rotated.isErased('user_1')).toBe(true);
    expect(await createFirestoreErasedStore(db, { key: KEY }).isErased('user_1')).toBe(true); // migrated when read
    expect(await rotated.isErased('user_2')).toBe(false);
    await rotated.clear('user_1');
    expect(await rotated.isErased('user_1')).toBe(false); // clearing removes the old mark too
  });

  it('refuses a missing, short or non-text key, a bad previous key, an empty or too long id, a bad collection and a bad database', async () => {
    const db = createFakePaymentDb();
    for (const key of [undefined, '', 'short', 'k'.repeat(15), 42, null]) {
      expect(() => createFirestoreErasedStore(db, { key: key as never }), String(key)).toThrow(
        TypeError,
      );
    }
    expect(() => createFirestoreErasedStore(db, { key: KEY, previousKeys: ['x'] })).toThrow(
      TypeError,
    );
    expect(() => createFirestoreErasedStore(db, { key: KEY, previousKeys: 'x' as never })).toThrow(
      TypeError,
    );
    const store = createFirestoreErasedStore(db, { key: KEY });
    await expect(store.mark('')).rejects.toThrow(TypeError);
    await expect(store.isErased('a'.repeat(129))).rejects.toThrow(TypeError);
    await expect(store.clear(42 as never)).rejects.toThrow(TypeError);
    expect(() => createFirestoreErasedStore(db, { key: KEY, collection: '1/x' })).toThrow(
      TypeError,
    );
    expect(() => createFirestoreErasedStore({} as never, { key: KEY })).toThrow(TypeError);
  });

  it('reads a document without the flag as not erased', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreErasedStore(db, { key: KEY });
    await store.mark('user_1');
    const key = [...db.docs.keys()][0] as string;
    db.docs.set(key, { changedAt: 1 });
    expect(await store.isErased('user_1')).toBe(false);
  });
});
