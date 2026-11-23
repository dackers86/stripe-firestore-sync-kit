import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createFirestoreTrialStore } from '../src/checkout/firestore-trial-store.js';
import { createMemoryTrialStore } from '../src/checkout/memory-trial-store.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';

const SUB = 'price_fakeSubscription1';
const SUB2 = 'price_fakeSubscription2';

describe('createMemoryTrialStore', () => {
  it('claims once per user and price, and lets a released claim be taken again', async () => {
    const store = createMemoryTrialStore();
    expect(await store.claim('user_1', SUB)).toBe(true);
    expect(await store.claim('user_1', SUB)).toBe(false);
    expect(await store.claim('user_1', SUB2)).toBe(true);
    expect(await store.claim('user_2', SUB)).toBe(true);
    await store.release('user_1', SUB);
    expect(await store.claim('user_1', SUB)).toBe(true);
  });
});

describe("trial stores: one user cannot release another user's claim", () => {
  it.each([
    ['memory', () => createMemoryTrialStore()],
    ['Firestore', () => createFirestoreTrialStore(createFakePaymentDb())],
  ])('%s store: releasing user B leaves the claim of user A', async (_name, make) => {
    const store = make();
    expect(await store.claim('user_a', SUB)).toBe(true);
    expect(await store.claim('user_b', SUB)).toBe(true);
    await store.release('user_b', SUB);
    expect(await store.claim('user_a', SUB)).toBe(false); // still claimed by A
    expect(await store.claim('user_b', SUB)).toBe(true); // B's own claim was released
  });
});

describe('createFirestoreTrialStore', () => {
  const hashOf = (uid: string, priceId: string): string =>
    createHash('sha256').update(`${uid}\n${priceId}`).digest('hex');

  it('claims once per user and price and keeps the record across a restart', async () => {
    const db = createFakePaymentDb();
    expect(await createFirestoreTrialStore(db).claim('user_1', SUB)).toBe(true);
    expect(await createFirestoreTrialStore(db).claim('user_1', SUB)).toBe(false);
    expect(await createFirestoreTrialStore(db).claim('user_1', SUB2)).toBe(true);
  });

  it('lets only one of two claims that run at the same time win', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreTrialStore(db);
    const answers = await Promise.all([store.claim('user_1', SUB), store.claim('user_1', SUB)]);
    expect(answers.filter(Boolean)).toHaveLength(1);
  });

  it('stores the record under a hash and holds the user id, the price id and the time', async () => {
    const db = createFakePaymentDb();
    await createFirestoreTrialStore(db, { now: () => 5_000 }).claim('user/with/slashes', SUB);
    expect([...db.docs.keys()]).toEqual([`stripeTrials/${hashOf('user/with/slashes', SUB)}`]);
    expect([...db.docs.values()][0]).toEqual({
      uid: 'user/with/slashes',
      priceId: SUB,
      claimed: true,
      claimedAt: 5_000,
    });
  });

  it('marks the record as not claimed on release, deletes nothing, and a repeat release is harmless', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreTrialStore(db);
    await store.claim('user_1', SUB);
    await store.release('user_1', SUB);
    await store.release('user_1', SUB);
    expect(db.docs.size).toBe(1);
    expect([...db.docs.values()][0]).toMatchObject({ claimed: false });
    expect(await store.claim('user_1', SUB)).toBe(true);
  });

  it('refuses a bad user id, a bad price id, a bad collection and a bad database', async () => {
    const store = createFirestoreTrialStore(createFakePaymentDb());
    await expect(store.claim('', SUB)).rejects.toThrow(TypeError);
    await expect(store.claim('a'.repeat(129), SUB)).rejects.toThrow(TypeError);
    await expect(store.claim('user_1', 'not a price')).rejects.toThrow(TypeError);
    expect(() => createFirestoreTrialStore(createFakePaymentDb(), { collection: '1/x' })).toThrow(
      TypeError,
    );
    expect(() => createFirestoreTrialStore({} as never)).toThrow(TypeError);
  });
});
