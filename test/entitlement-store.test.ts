import { describe, expect, it } from 'vitest';
import { createFirestoreEntitlementStore } from '../src/entitlements/firestore-entitlement-store.js';
import type { EntitlementState } from '../src/entitlements/types.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';

const STATE: EntitlementState = {
  customerId: 'cus_test_1',
  features: ['export', 'sso'],
  truncated: false,
  observedAt: 1_000,
};

describe('createFirestoreEntitlementStore', () => {
  it('writes one document per user and answers written', async () => {
    const db = createFakePaymentDb();
    expect(await createFirestoreEntitlementStore(db).apply('user_1', STATE)).toBe('written');
    expect(db.docs.get('stripeEntitlements/user_1')).toMatchObject(STATE);
  });

  it('writes the same state twice without changing it (repeat-safe)', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreEntitlementStore(db);
    await store.apply('user_1', STATE);
    await store.apply('user_1', STATE);
    expect(db.docs.size).toBe(1);
    expect(db.docs.get('stripeEntitlements/user_1')).toMatchObject(STATE);
  });

  it('replaces the list of features, so a revoked feature disappears', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreEntitlementStore(db);
    await store.apply('user_1', STATE);
    await store.apply('user_1', { ...STATE, features: ['export'], observedAt: 2_000 });
    expect(db.docs.get('stripeEntitlements/user_1')?.['features']).toEqual(['export']);
    await store.apply('user_1', { ...STATE, features: [], observedAt: 3_000 });
    expect(db.docs.get('stripeEntitlements/user_1')?.['features']).toEqual([]);
  });

  it('refuses to overwrite newer state with an older observation', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreEntitlementStore(db);
    await store.apply('user_1', { ...STATE, observedAt: 2_000 });
    expect(await store.apply('user_1', { ...STATE, features: [], observedAt: 1_500 })).toBe(
      'stale',
    );
    expect(db.docs.get('stripeEntitlements/user_1')?.['features']).toEqual(['export', 'sso']);
  });

  it('gives every write and every emptying a new revision', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreEntitlementStore(db);
    const revisions = [await store.revision('user_1')];
    await store.apply('user_1', STATE);
    revisions.push(await store.revision('user_1'));
    await store.apply('user_1', STATE);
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
    await createFirestoreEntitlementStore(db).apply('user_1', STATE);
    expect(db.docs.get('stripeEntitlements/user_1')?.['note']).toBe('kept');
  });

  it('uses the collection it was given and refuses a bad collection, a bad user id or a bad database', async () => {
    const db = createFakePaymentDb();
    await createFirestoreEntitlementStore(db, { collection: 'entitlements' }).apply(
      'user_1',
      STATE,
    );
    expect([...db.docs.keys()]).toEqual(['entitlements/user_1']);
    expect(() => createFirestoreEntitlementStore(db, { collection: '../x' })).toThrow(TypeError);
    for (const uid of ['a/b', '', 'a'.repeat(200), '..'])
      await expect(createFirestoreEntitlementStore(db).apply(uid, STATE)).rejects.toThrow(
        TypeError,
      );
    expect(() => createFirestoreEntitlementStore({} as never)).toThrow(TypeError);
  });

  it('lets a failing commit reach the caller and writes nothing', async () => {
    const db = createFakePaymentDb();
    db.failNextCommit = new Error('store down');
    await expect(createFirestoreEntitlementStore(db).apply('user_1', STATE)).rejects.toThrow(
      'store down',
    );
    expect(db.docs.size).toBe(0);
  });
});
