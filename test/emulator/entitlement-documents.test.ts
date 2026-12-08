import { describe, expect, it } from 'vitest';
import { createFirestoreEntitlementStore } from '../../src/entitlements/firestore-entitlement-store.js';
import type { EntitlementState } from '../../src/entitlements/types.js';
import { apply } from '../support/upsert.js';
import { emulatorDb, uniqueCollection } from './support.js';

const STATE: EntitlementState = {
  customerId: 'cus_test_1',
  features: ['export', 'sso'],
  truncated: false,
  observedAt: 1_000,
};

describe('entitlement documents on the emulator', () => {
  it('stores the lookup keys under the user id, replaces the list on a later write and writes a repeat without a second document', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('entitlements');
    const store = createFirestoreEntitlementStore(db, { collection });
    expect(await apply(store, 'user_1', STATE)).toBe('written');
    expect(await apply(store, 'user_1', STATE)).toBe('written');
    expect(
      await apply(store, 'user_1', { ...STATE, features: ['export'], observedAt: 2_000 }),
    ).toBe('written');
    expect((await db.collection(collection).get()).size).toBe(1);
    expect((await db.collection(collection).doc('user_1').get()).data()).toMatchObject({
      ...STATE,
      features: ['export'],
      observedAt: 2_000,
    });
    expect(await apply(store, 'user_1', { ...STATE, features: [], observedAt: 3_000 })).toBe(
      'written',
    );
    expect((await db.collection(collection).doc('user_1').get()).data()?.['features']).toEqual([]);
  });

  it('writes only on the revision read before the fetch, whatever the times say, and keeps fields it does not own', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('entitlements');
    await db
      .collection(collection)
      .doc('user_1')
      .set({ ...STATE, observedAt: 2_000, note: 'kept' });
    const store = createFirestoreEntitlementStore(db, { collection });
    const before = await store.revision('user_1');
    expect(before).toBe('@2000');
    expect(
      await store.apply('user_1', { ...STATE, features: ['sso'], observedAt: 1_500 }, before),
    ).toBe('written');
    expect(await store.apply('user_1', { ...STATE, features: [], observedAt: 9_000 }, before)).toBe(
      'conflict',
    );
    expect((await db.collection(collection).doc('user_1').get()).data()).toMatchObject({
      note: 'kept',
      features: ['sso'],
    });
  });

  it('empties the records of a deleted customer, found by the customer id, and no later write brings the features back', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('entitlements');
    const store = createFirestoreEntitlementStore(db, { collection });
    await apply(store, 'user_1', STATE);
    await apply(store, 'user_2', { ...STATE, customerId: 'cus_test_2' });
    expect(await store.clearCustomer('cus_test_1', 2_000)).toBe(1);
    const read = async (uid: string) => (await db.collection(collection).doc(uid).get()).data();
    expect(await read('user_1')).toMatchObject({ features: [], customerDeleted: true });
    expect((await read('user_2'))?.['features']).toEqual(['export', 'sso']);
    expect(await apply(store, 'user_1', { ...STATE, observedAt: 9_000 })).toBe('stale');
    expect(await apply(store, 'user_1', { ...STATE, customerId: 'cus_test_3' })).toBe('written');
    expect(await read('user_1')).toMatchObject({ customerDeleted: false });
    expect(await store.clearCustomer('cus_test_none', 3_000)).toBe(0);
    expect((await db.collection(collection).get()).size).toBe(2);
  });

  it('empties more records of one customer than one batch holds', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('entitlements');
    const store = createFirestoreEntitlementStore(db, { collection });
    const batch = db.batch();
    for (let i = 0; i < 250; i += 1) {
      batch.set(db.collection(collection).doc(`user_${String(i)}`), STATE);
    }
    await batch.commit();
    expect(await store.clearCustomer('cus_test_1', 2_000)).toBe(250);
    const left = await db.collection(collection).where('features', '!=', []).get();
    expect(left.size).toBe(0);
  }, 60_000);
});
