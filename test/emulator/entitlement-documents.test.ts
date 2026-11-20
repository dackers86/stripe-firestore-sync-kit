import { describe, expect, it } from 'vitest';
import { createFirestoreEntitlementStore } from '../../src/entitlements/firestore-entitlement-store.js';
import type { EntitlementState } from '../../src/entitlements/types.js';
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
    expect(await store.apply('user_1', STATE)).toBe('written');
    expect(await store.apply('user_1', STATE)).toBe('written');
    expect(await store.apply('user_1', { ...STATE, features: ['export'], observedAt: 2_000 })).toBe(
      'written',
    );
    expect((await db.collection(collection).get()).size).toBe(1);
    expect((await db.collection(collection).doc('user_1').get()).data()).toEqual({
      ...STATE,
      features: ['export'],
      observedAt: 2_000,
    });
    expect(await store.apply('user_1', { ...STATE, features: [], observedAt: 3_000 })).toBe(
      'written',
    );
    expect((await db.collection(collection).doc('user_1').get()).data()?.['features']).toEqual([]);
  });

  it('refuses an older observation and keeps fields it does not own', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('entitlements');
    await db
      .collection(collection)
      .doc('user_1')
      .set({ ...STATE, observedAt: 2_000, note: 'kept' });
    const store = createFirestoreEntitlementStore(db, { collection });
    expect(await store.apply('user_1', { ...STATE, features: [], observedAt: 1_500 })).toBe(
      'stale',
    );
    expect(await store.apply('user_1', { ...STATE, features: ['sso'], observedAt: 5_000 })).toBe(
      'written',
    );
    expect((await db.collection(collection).doc('user_1').get()).data()).toMatchObject({
      note: 'kept',
      features: ['sso'],
    });
  });
});
