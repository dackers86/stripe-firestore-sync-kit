import { describe, expect, it } from 'vitest';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createMemoryErasedStore } from '../src/erasure/erased-memory-store.js';
import type { ErasedUserStore } from '../src/erasure/erased-types.js';
import { ErasureIncompleteError, createUserErasure } from '../src/erasure/erase-user.js';
import { createFakeErasureDb } from './support/fake-erasure-db.js';

const event = (uid: unknown) => ({ data: { uid } });

function setup(erased: ErasedUserStore | undefined, order: string[] = []) {
  const db = createFakeErasureDb();
  db.put('stripePayments/pi_1', { firebaseUid: 'user_1', amount: 1 });
  const store = createMemoryCustomerStore();
  const mark = erased?.mark.bind(erased);
  const marking: ErasedUserStore | undefined =
    erased === undefined
      ? undefined
      : {
          ...erased,
          mark: async (uid) => {
            order.push('mark');
            await mark?.(uid);
          },
        };
  const erase = createUserErasure({
    erased: false,
    db,
    store,
    cancelSubscriptions: false,
    ...(marking === undefined ? {} : { erased: marking }),
  });
  return { db, erase };
}

describe('erasure writes the erased-user marker', () => {
  it('marks the user before it removes anything, and keeps the mark after a successful run', async () => {
    const erased = createMemoryErasedStore();
    const order: string[] = [];
    const t = setup(erased, order);
    const originalDelete = t.db.calls.push.bind(t.db.calls);
    t.db.calls.push = (...items: string[]) => {
      order.push(`db ${items.join(' ')}`);
      return originalDelete(...items);
    };
    await t.erase(event('user_1'));
    expect(order[0]).toBe('mark');
    expect(order.filter((o) => o === 'mark')).toHaveLength(1);
    expect(await erased.isErased('user_1')).toBe(true);
    expect(await erased.isErased('user_2')).toBe(false);
  });

  it('marks an id stored under an older rule too, and marks again on a repeat run', async () => {
    const erased = createMemoryErasedStore();
    const t = setup(erased);
    await t.erase(event('a/b'));
    await t.erase(event('a/b'));
    expect(await erased.isErased('a/b')).toBe(true);
  });

  it('does not mark an event without a usable user id', async () => {
    const erased = createMemoryErasedStore();
    const t = setup(erased);
    expect((await t.erase(event(''))) as unknown).toEqual({ skipped: 'invalid_user' });
    expect(await erased.isErased('')).toBe(false);
  });

  it('still erases everything when the mark cannot be written, then reports the step as failed', async () => {
    const broken: ErasedUserStore = {
      isErased: () => Promise.resolve(false),
      mark: () => Promise.reject(new Error('store down')),
      clear: () => Promise.resolve(),
    };
    const t = setup(broken);
    await expect(t.erase(event('user_1'))).rejects.toThrow(ErasureIncompleteError);
    await expect(t.erase(event('user_1'))).rejects.toMatchObject({ steps: ['marker'] });
    expect(t.db.count('stripePayments')).toBe(0); // the records were removed all the same
  });

  it('works without a marker store, as before', async () => {
    const t = setup(undefined);
    expect(await t.erase(event('user_1'))).toMatchObject({ removed: { payments: 1 } });
  });

  it('refuses a marker store that cannot mark', () => {
    expect(() =>
      createUserErasure({
        db: createFakeErasureDb(),
        store: createMemoryCustomerStore(),
        erased: {} as never,
      }),
    ).toThrow(TypeError);
  });
});
