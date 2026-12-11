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
  it('stores the kept fields under the customer id, reads a legacy document, keeps other fields, and never brings a deleted customer back', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('records');
    const store = createFirestoreCustomerRecordStore(db, { collection });
    await db.collection(collection).doc('cus_test_1').set({ note: 'kept', observedAt: 500 }); // no revision field
    expect(await store.revision('cus_test_1')).toBe('@500');
    expect(await store.apply('cus_test_1', STATE, '@400')).toBe('conflict');
    expect(await store.apply('cus_test_1', STATE, '@500')).toBe('written');
    expect(
      await store.apply(
        'cus_test_1',
        { ...STATE, taxExempt: 'exempt', observedAt: 3_000 },
        await store.revision('cus_test_1'),
      ),
    ).toBe('written');
    const read = async () => (await db.collection(collection).doc('cus_test_1').get()).data();
    expect(await read()).toMatchObject({
      ...STATE,
      note: 'kept',
      taxExempt: 'exempt',
      observedAt: 3_000,
    });
    expect(typeof (await read())?.['revision']).toBe('string');
    expect(await store.markDeleted('cus_test_1', 2_500)).toBe('written'); // a deletion needs no revision
    expect(await read()).toMatchObject({
      deleted: true,
      taxExempt: null,
      firebaseUid: 'user_1',
      observedAt: 2_500,
    });
    expect(await store.apply('cus_test_1', STATE, await store.revision('cus_test_1'))).toBe(
      'stale',
    );
    expect(await store.markDeleted('cus_never', 1)).toBe('absent');
    expect((await db.collection(collection).get()).size).toBe(1);
  });

  it('lets exactly one of many simultaneous writes to one customer win a round', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('records');
    const store = createFirestoreCustomerRecordStore(db, { collection });
    expect(await store.apply('cus_test_1', STATE, 'absent')).toBe('written');
    const read = await store.revision('cus_test_1');
    const answers = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        store.applyTaxIds(
          'cus_test_1',
          {
            firebaseUid: 'user_1',
            taxIds: [{ id: `txi_${String(i)}`, type: 'eu_vat', status: 'pending' }], // each writer holds a different list
            taxIdsTruncated: false,
            taxIdsObservedAt: 2_000 + i,
          },
          read,
        ),
      ),
    );
    expect(answers.filter((a) => a === 'written')).toHaveLength(1);
    expect(answers.filter((a) => a === 'conflict')).toHaveLength(19);
    expect((await db.collection(collection).get()).size).toBe(1);
  });

  it('stores the tax ID list as a whole array under the same revision as the customer fields', async () => {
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
    expect(await store.applyTaxIds('cus_test_1', ids(['txi_1'], 1_500), 'absent')).toBe('absent');
    expect((await db.collection(collection).get()).size).toBe(0);
    expect(await store.apply('cus_test_1', STATE, 'absent')).toBe('written');
    const first = await store.revision('cus_test_1');
    expect(await store.applyTaxIds('cus_test_1', ids(['txi_1', 'txi_2'], 2_000), first)).toBe(
      'written',
    );
    // the list write moved the revision on, so a write on the earlier one conflicts, for the list and for the customer fields
    expect(await store.applyTaxIds('cus_test_1', ids(['txi_2'], 3_000), first)).toBe('conflict');
    expect(await store.apply('cus_test_1', { ...STATE, taxExempt: 'exempt' }, first)).toBe(
      'conflict',
    );
    expect(
      await store.applyTaxIds(
        'cus_test_1',
        ids(['txi_2'], 3_000),
        await store.revision('cus_test_1'),
      ),
    ).toBe('written');
    expect(await read()).toMatchObject({
      taxExempt: 'none',
      observedAt: 1_000,
      taxIds: [{ id: 'txi_2', type: 'eu_vat', status: 'pending' }],
      taxIdsObservedAt: 3_000,
    });
    expect(
      await store.applyTaxIds('cus_test_1', ids([], 4_000), await store.revision('cus_test_1')),
    ).toBe('written');
    expect((await read())?.['taxIds']).toEqual([]);
    expect(await store.markDeleted('cus_test_1', 5_000)).toBe('written');
    expect(
      await store.applyTaxIds(
        'cus_test_1',
        ids(['txi_1'], 6_000),
        await store.revision('cus_test_1'),
      ),
    ).toBe('stale');
  });

  it('writes the customer fields and the tax ID list together in one write', async () => {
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
      await store.apply(
        'cus_test_1',
        { ...STATE, observedAt: 2_000 },
        'absent',
        list('txi_1', 2_000),
      ),
    ).toBe('written');
    expect(await read()).toMatchObject({
      taxExempt: 'none',
      observedAt: 2_000,
      taxIds: [{ id: 'txi_1' }],
      taxIdsObservedAt: 2_000,
    });
    // no list: the stored list stays
    expect(
      await store.apply(
        'cus_test_1',
        { ...STATE, taxExempt: 'exempt', observedAt: 5_000 },
        await store.revision('cus_test_1'),
      ),
    ).toBe('written');
    expect(await read()).toMatchObject({
      taxExempt: 'exempt',
      observedAt: 5_000,
      taxIds: [{ id: 'txi_1' }],
    });
    expect((await db.collection(collection).get()).size).toBe(1);
  });
});
