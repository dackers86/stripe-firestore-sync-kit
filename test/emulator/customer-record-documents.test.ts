import { describe, expect, it } from 'vitest';
import { createFirestoreCustomerRecordStore } from '../../src/customers/firestore-record-store.js';
import type { CustomerRecordState } from '../../src/customers/types.js';
import { emulatorDb, uniqueCollection } from './support.js';

const STATE: CustomerRecordState = {
  firebaseUid: 'user_1',
  deleted: false,
  taxExempt: 'none',
  created: 1_798_765_000,
  observedAt: 1_000,
};

describe('customer record documents on the emulator', () => {
  it('stores the kept fields under the customer id, keeps newer state, keeps other fields, and never brings a deleted customer back', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('records');
    const store = createFirestoreCustomerRecordStore(db, { collection });
    await db.collection(collection).doc('cus_test_1').set({ note: 'kept', observedAt: 500 });
    expect(await store.apply('cus_test_1', STATE)).toBe('written');
    expect(
      await store.apply('cus_test_1', { ...STATE, taxExempt: 'exempt', observedAt: 3_000 }),
    ).toBe('written');
    expect(
      await store.apply('cus_test_1', { ...STATE, taxExempt: 'reverse', observedAt: 2_000 }),
    ).toBe('stale');
    const read = async () => (await db.collection(collection).doc('cus_test_1').get()).data();
    expect(await read()).toEqual({
      ...STATE,
      note: 'kept',
      taxExempt: 'exempt',
      observedAt: 3_000,
    });
    expect(await store.markDeleted('cus_test_1', 2_500)).toBe('stale');
    expect(await store.markDeleted('cus_test_1', 4_000)).toBe('written');
    expect(await read()).toMatchObject({
      deleted: true,
      taxExempt: null,
      firebaseUid: 'user_1',
      observedAt: 4_000,
    });
    expect(await store.apply('cus_test_1', { ...STATE, observedAt: 5_000 })).toBe('stale');
    expect(await store.markDeleted('cus_never', 1)).toBe('absent');
    expect((await db.collection(collection).get()).size).toBe(1);
  });

  it('writes one document for two deliveries at the same time', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('records');
    const store = createFirestoreCustomerRecordStore(db, { collection });
    await Promise.all([store.apply('cus_test_1', STATE), store.apply('cus_test_1', STATE)]);
    expect((await db.collection(collection).get()).size).toBe(1);
  });

  it('stores the tax ID list as a whole array, so a deleted tax ID disappears, ordered on its own time and apart from the customer fields', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('records');
    const store = createFirestoreCustomerRecordStore(db, { collection });
    const read = async () => (await db.collection(collection).doc('cus_test_1').get()).data();
    const ids = (list: readonly string[], at: number) => ({
      firebaseUid: 'user_1',
      taxIds: list.map((id) => ({ id, type: 'eu_vat', status: 'pending' as const })),
      taxIdsTruncated: false,
      taxIdsObservedAt: at,
    });
    expect(await store.applyTaxIds('cus_test_1', ids(['txi_1'], 1_500))).toBe('absent');
    expect((await db.collection(collection).get()).size).toBe(0);
    expect(await store.apply('cus_test_1', STATE)).toBe('written');
    expect(await store.applyTaxIds('cus_test_1', ids(['txi_1', 'txi_2'], 2_000))).toBe('written');
    expect(await store.applyTaxIds('cus_test_1', ids(['txi_2'], 3_000))).toBe('written');
    expect(await store.applyTaxIds('cus_test_1', ids(['txi_1', 'txi_2'], 2_500))).toBe('stale');
    expect(await read()).toMatchObject({
      taxExempt: 'none',
      observedAt: 1_000,
      taxIds: [{ id: 'txi_2', type: 'eu_vat', status: 'pending' }],
      taxIdsObservedAt: 3_000,
    });
    expect(await store.applyTaxIds('cus_test_1', ids([], 4_000))).toBe('written');
    expect((await read())?.['taxIds']).toEqual([]);
    expect(await store.markDeleted('cus_test_1', 5_000)).toBe('written');
    expect(await store.applyTaxIds('cus_test_1', ids(['txi_1'], 6_000))).toBe('stale');
  });

  it('writes the customer fields and the tax ID list together, each part ordered on its own time', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('records');
    const store = createFirestoreCustomerRecordStore(db, { collection });
    const read = async () => (await db.collection(collection).doc('cus_test_1').get()).data();
    const list = (id: string, at: number) => ({
      firebaseUid: 'user_1',
      taxIds: [{ id, type: 'eu_vat', status: 'verified' as const }],
      taxIdsTruncated: false,
      taxIdsObservedAt: at,
    });
    expect(
      await store.apply('cus_test_1', { ...STATE, observedAt: 2_000 }, list('txi_1', 2_000)),
    ).toBe('written');
    expect(await read()).toMatchObject({
      taxExempt: 'none',
      observedAt: 2_000,
      taxIds: [{ id: 'txi_1' }],
      taxIdsObservedAt: 2_000,
    });
    // older customer fields, newer list: only the list is written
    expect(
      await store.apply(
        'cus_test_1',
        { ...STATE, taxExempt: 'reverse', observedAt: 1_000 },
        list('txi_2', 3_000),
      ),
    ).toBe('written');
    expect(await read()).toMatchObject({
      taxExempt: 'none',
      observedAt: 2_000,
      taxIds: [{ id: 'txi_2' }],
      taxIdsObservedAt: 3_000,
    });
    // newer customer fields, older list: only the customer fields are written
    expect(
      await store.apply(
        'cus_test_1',
        { ...STATE, taxExempt: 'exempt', observedAt: 4_000 },
        list('txi_3', 2_500),
      ),
    ).toBe('written');
    expect(await read()).toMatchObject({
      taxExempt: 'exempt',
      observedAt: 4_000,
      taxIds: [{ id: 'txi_2' }],
      taxIdsObservedAt: 3_000,
    });
    // both older: nothing
    expect(await store.apply('cus_test_1', { ...STATE, observedAt: 500 }, list('txi_4', 500))).toBe(
      'stale',
    );
    // no list: the stored list stays
    expect(await store.apply('cus_test_1', { ...STATE, observedAt: 5_000 })).toBe('written');
    expect(await read()).toMatchObject({ observedAt: 5_000, taxIds: [{ id: 'txi_2' }] });
    expect((await db.collection(collection).get()).size).toBe(1);
  });
});
