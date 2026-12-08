import { describe, expect, it } from 'vitest';
import { createFirestoreEntitlementStore } from '../src/entitlements/firestore-entitlement-store.js';
import type { EntitlementState } from '../src/entitlements/types.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';
import { apply } from './support/upsert.js';

const STATE: EntitlementState = {
  customerId: 'cus_test_1',
  features: ['export', 'sso'],
  truncated: false,
  observedAt: 1_000,
};

describe('createFirestoreEntitlementStore', () => {
  it('writes one document per user and answers written', async () => {
    const db = createFakePaymentDb();
    expect(await apply(createFirestoreEntitlementStore(db), 'user_1', STATE)).toBe('written');
    expect(db.docs.get('stripeEntitlements/user_1')).toMatchObject(STATE);
  });

  it('writes the same state twice without changing it (repeat-safe)', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreEntitlementStore(db);
    await apply(store, 'user_1', STATE);
    await apply(store, 'user_1', STATE);
    expect(db.docs.size).toBe(1);
    expect(db.docs.get('stripeEntitlements/user_1')).toMatchObject(STATE);
  });

  it('replaces the list of features, so a revoked feature disappears', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreEntitlementStore(db);
    await apply(store, 'user_1', STATE);
    await apply(store, 'user_1', { ...STATE, features: ['export'], observedAt: 2_000 });
    expect(db.docs.get('stripeEntitlements/user_1')?.['features']).toEqual(['export']);
    await apply(store, 'user_1', { ...STATE, features: [], observedAt: 3_000 });
    expect(db.docs.get('stripeEntitlements/user_1')?.['features']).toEqual([]);
  });

  it('writes only on the revision read before the fetch, whatever the times say, and every write changes the revision', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreEntitlementStore(db);
    const before = await store.revision('user_1');
    expect(await store.apply('user_1', { ...STATE, observedAt: 1_000 }, before)).toBe('written');
    const after = await store.revision('user_1');
    expect(after).not.toBe(before);
    // a write made on the revision before the first one is refused, though its time is later
    expect(await store.apply('user_1', { ...STATE, features: [], observedAt: 9_000 }, before)).toBe(
      'conflict',
    );
    expect(db.docs.get('stripeEntitlements/user_1')?.['features']).toEqual(['export', 'sso']);
    // a write made on the current revision is taken, though its time is earlier
    expect(await store.apply('user_1', { ...STATE, features: [], observedAt: 500 }, after)).toBe(
      'written',
    );
    expect(db.docs.get('stripeEntitlements/user_1')?.['features']).toEqual([]);
  });

  it('never writes again for a customer whose record says it was deleted, and gives a new revision on emptying', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreEntitlementStore(db);
    await apply(store, 'user_1', STATE);
    const before = await store.revision('user_1');
    expect(await store.clearCustomer('cus_test_1', 2_000)).toBe(1);
    const emptied = await store.revision('user_1');
    expect(emptied).not.toBe(before);
    expect(await store.apply('user_1', STATE, emptied)).toBe('stale');
    expect(await store.apply('user_1', { ...STATE, customerId: 'cus_test_2' }, emptied)).toBe(
      'written',
    );
    expect(db.docs.get('stripeEntitlements/user_1')).toMatchObject({
      customerId: 'cus_test_2',
      customerDeleted: false,
    });
  });

  it('gives every write and every emptying a new revision', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreEntitlementStore(db);
    const revisions = [await store.revision('user_1')];
    await apply(store, 'user_1', STATE);
    revisions.push(await store.revision('user_1'));
    await apply(store, 'user_1', STATE);
    revisions.push(await store.revision('user_1'));
    await store.clearCustomer('cus_test_1', 2_000);
    revisions.push(await store.revision('user_1'));
    expect(revisions[0]).toBe('absent');
    expect(new Set(revisions).size).toBe(4);
  });

  it('reads the revision of a record that an earlier version wrote without one from its time', async () => {
    const db = createFakePaymentDb();
    db.docs.set('stripeEntitlements/user_1', { ...STATE, observedAt: 700 });
    const store = createFirestoreEntitlementStore(db);
    expect(await store.revision('user_1')).toBe('@700');
    expect(await store.revision('user_2')).toBe('absent');
  });

  it('keeps fields it does not own', async () => {
    const db = createFakePaymentDb();
    db.docs.set('stripeEntitlements/user_1', { ...STATE, observedAt: 500, note: 'kept' });
    await apply(createFirestoreEntitlementStore(db), 'user_1', STATE);
    expect(db.docs.get('stripeEntitlements/user_1')?.['note']).toBe('kept');
  });

  it('uses the collection it was given and refuses a bad collection, a bad user id or a bad database', async () => {
    const db = createFakePaymentDb();
    await apply(
      createFirestoreEntitlementStore(db, { collection: 'entitlements' }),
      'user_1',
      STATE,
    );
    expect([...db.docs.keys()]).toEqual(['entitlements/user_1']);
    expect(() => createFirestoreEntitlementStore(db, { collection: '../x' })).toThrow(TypeError);
    for (const uid of ['a/b', '', 'a'.repeat(200), '..'])
      await expect(createFirestoreEntitlementStore(db).apply(uid, STATE, 'absent')).rejects.toThrow(
        TypeError,
      );
    expect(() => createFirestoreEntitlementStore({} as never)).toThrow(TypeError);
  });

  it('lets a failing commit reach the caller and writes nothing', async () => {
    const db = createFakePaymentDb();
    db.failNextCommit = new Error('store down');
    await expect(apply(createFirestoreEntitlementStore(db), 'user_1', STATE)).rejects.toThrow(
      'store down',
    );
    expect(db.docs.size).toBe(0);
  });
});
