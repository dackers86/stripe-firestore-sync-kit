import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createFirestoreErasedStore } from '../src/erasure/erased-firestore-store.js';
import { createMemoryErasedStore } from '../src/erasure/erased-memory-store.js';
import type { ErasedUserStore } from '../src/erasure/erased-types.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';

const kinds: [string, () => ErasedUserStore][] = [
  ['memory', () => createMemoryErasedStore()],
  ['Firestore (fake)', () => createFirestoreErasedStore(createFakePaymentDb())],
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
  it('keeps one document per user under a hash of the id, with the state and the time and no user id', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreErasedStore(db, { now: () => 4_000 });
    await store.mark('user/odd id');
    const hash = createHash('sha256').update('user/odd id').digest('hex');
    expect([...db.docs.keys()]).toEqual([`stripeErasedUsers/${hash}`]);
    expect([...db.docs.values()][0]).toEqual({ erased: true, changedAt: 4_000 });
    await store.clear('user/odd id');
    expect([...db.docs.values()][0]).toEqual({ erased: false, changedAt: 4_000 }); // the flag is set to false: nothing is deleted
  });

  it('refuses an empty or too long id, a bad collection and a bad database', async () => {
    const store = createFirestoreErasedStore(createFakePaymentDb());
    await expect(store.mark('')).rejects.toThrow(TypeError);
    await expect(store.isErased('a'.repeat(129))).rejects.toThrow(TypeError);
    await expect(store.clear(42 as never)).rejects.toThrow(TypeError);
    expect(() => createFirestoreErasedStore(createFakePaymentDb(), { collection: '1/x' })).toThrow(
      TypeError,
    );
    expect(() => createFirestoreErasedStore({} as never)).toThrow(TypeError);
  });

  it('reads a document without the flag as not erased', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreErasedStore(db);
    await store.mark('user_1');
    const key = [...db.docs.keys()][0] as string;
    db.docs.set(key, { changedAt: 1 });
    expect(await store.isErased('user_1')).toBe(false);
  });
});
