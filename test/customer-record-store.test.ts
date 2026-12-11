import { describe, expect, it } from 'vitest';
import { createFirestoreCustomerRecordStore } from '../src/customers/firestore-record-store.js';
import type { CustomerRecordState, TaxIdsState } from '../src/customers/types.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';

const DOC = 'stripeCustomerRecords/cus_test_1';
const state = (
  observedAt: number,
  taxExempt: CustomerRecordState['taxExempt'] = 'none',
): CustomerRecordState => ({
  firebaseUid: 'user_1',
  deleted: false,
  taxExempt,
  created: 1_798_765_000,
  observedAt,
});
const list = (id: string, at: number): TaxIdsState => ({
  firebaseUid: 'user_1',
  taxIds: [{ id, type: 'eu_vat', status: 'verified' }],
  taxIdsTruncated: false,
  taxIdsObservedAt: at,
});

describe('the customer record store: written, stale and absent', () => {
  it("answers 'stale' and writes nothing when the customer fields and the tax ID list are both older than what is stored", async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreCustomerRecordStore(db);
    expect(await store.apply('cus_test_1', state(5_000, 'reverse'), list('txi_new', 5_000))).toBe(
      'written',
    );
    const before = structuredClone(db.docs.get(DOC));
    const transactionsBefore = db.transactions;
    expect(await store.apply('cus_test_1', state(1_000, 'exempt'), list('txi_old', 1_000))).toBe(
      'stale',
    );
    expect(db.docs.get(DOC)).toEqual(before);
    expect(db.transactions).toBe(transactionsBefore + 1); // it read, and wrote nothing
    expect(db.docs.get(DOC)).toMatchObject({ taxExempt: 'reverse', taxIds: [{ id: 'txi_new' }] });
  });

  it("answers 'stale' for older customer fields without a list, and 'written' when either part is newer", async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreCustomerRecordStore(db);
    await store.apply('cus_test_1', state(5_000), list('txi_a', 5_000));
    expect(await store.apply('cus_test_1', state(1_000, 'exempt'))).toBe('stale');
    expect(await store.apply('cus_test_1', state(1_000, 'exempt'), list('txi_b', 6_000))).toBe(
      'written',
    ); // only the newer list is written
    expect(db.docs.get(DOC)).toMatchObject({
      taxExempt: 'none',
      observedAt: 5_000,
      taxIds: [{ id: 'txi_b' }],
      taxIdsObservedAt: 6_000,
    });
    expect(await store.apply('cus_test_1', state(7_000, 'exempt'), list('txi_c', 2_000))).toBe(
      'written',
    ); // only the newer fields are written
    expect(db.docs.get(DOC)).toMatchObject({
      taxExempt: 'exempt',
      observedAt: 7_000,
      taxIds: [{ id: 'txi_b' }],
      taxIdsObservedAt: 6_000,
    });
  });

  it("answers 'stale' for a deleted record, 'stale' for an older list alone and 'absent' when there is no record to attach a list to", async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreCustomerRecordStore(db);
    expect(await store.applyTaxIds('cus_test_1', list('txi_a', 1_000))).toBe('absent');
    expect(db.docs.size).toBe(0);
    await store.apply('cus_test_1', state(5_000), list('txi_a', 5_000));
    expect(await store.applyTaxIds('cus_test_1', list('txi_old', 1_000))).toBe('stale');
    expect(await store.markDeleted('cus_test_1', 6_000)).toBe('written');
    const deleted = structuredClone(db.docs.get(DOC));
    expect(await store.apply('cus_test_1', state(9_000), list('txi_z', 9_000))).toBe('stale');
    expect(await store.applyTaxIds('cus_test_1', list('txi_z', 9_000))).toBe('stale');
    expect(db.docs.get(DOC)).toEqual(deleted);
  });
});

/** A record that has just been written has a revision; read it, as a handler does before its fetch. */
const revisionOf = (store: ReturnType<typeof createFirestoreCustomerRecordStore>) =>
  store.revision('cus_test_1');

describe('the customer record store, by revision', () => {
  it('reads `absent` for a record it does not have, and a new mark after every write', async () => {
    const store = createFirestoreCustomerRecordStore(createFakePaymentDb());
    expect(await revisionOf(store)).toBe('absent');
    await store.apply('cus_test_1', state(1_000), 'absent');
    const first = await revisionOf(store);
    expect(first).not.toBe('absent');
    await store.apply('cus_test_1', state(2_000, 'exempt'), first);
    expect(await revisionOf(store)).not.toBe(first);
  });

  it("answers 'conflict' and writes nothing when the record changed after the revision was read", async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreCustomerRecordStore(db);
    await store.apply('cus_test_1', state(5_000, 'reverse'), 'absent', list('txi_new', 5_000));
    const read = await revisionOf(store);
    await store.apply('cus_test_1', state(6_000, 'none'), read, list('txi_newer', 6_000)); // another writer
    const before = structuredClone(db.docs.get(DOC));
    expect(
      await store.apply('cus_test_1', state(1_000, 'exempt'), read, list('txi_old', 1_000)),
    ).toBe('conflict');
    expect(await store.applyTaxIds('cus_test_1', list('txi_old', 1_000), read)).toBe('conflict');
    expect(db.docs.get(DOC)).toEqual(before);
  });

  it('keeps the customer fields and the tax ID list under one revision', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreCustomerRecordStore(db);
    await store.apply('cus_test_1', state(5_000), 'absent', list('txi_a', 5_000));
    const read = await revisionOf(store);
    expect(await store.applyTaxIds('cus_test_1', list('txi_b', 6_000), read)).toBe('written');
    // the list write changed the revision, so a customer write on the earlier one conflicts
    expect(await store.apply('cus_test_1', state(7_000, 'exempt'), read)).toBe('conflict');
    expect(db.docs.get(DOC)).toMatchObject({ taxExempt: 'none', taxIds: [{ id: 'txi_b' }] });
    expect(await store.apply('cus_test_1', state(7_000, 'exempt'), await revisionOf(store))).toBe(
      'written',
    );
    expect(db.docs.get(DOC)).toMatchObject({ taxExempt: 'exempt', taxIds: [{ id: 'txi_b' }] });
  });

  it('answers conflict for a record that appeared after `absent` was read', async () => {
    const store = createFirestoreCustomerRecordStore(createFakePaymentDb());
    const read = await revisionOf(store);
    await store.apply('cus_test_1', state(1_000), 'absent');
    expect(await store.apply('cus_test_1', state(2_000, 'exempt'), read)).toBe('conflict');
  });

  it('reads a document written before the revision existed as a legacy record', async () => {
    const db = createFakePaymentDb();
    db.docs.set(DOC, { ...state(500), taxIds: [], taxIdsObservedAt: 800, note: 'kept' }); // no `revision` field
    const store = createFirestoreCustomerRecordStore(db);
    expect(await revisionOf(store)).toBe('@800');
    expect(await store.apply('cus_test_1', state(900, 'reverse'), '@500')).toBe('conflict');
    expect(await store.apply('cus_test_1', state(900, 'exempt'), '@800')).toBe('written');
    expect(db.docs.get(DOC)).toMatchObject({ taxExempt: 'exempt', note: 'kept' });
    expect(typeof db.docs.get(DOC)?.['revision']).toBe('string');
  });

  it("answers 'stale' for a deleted record, and 'absent' when there is no record to attach a list to", async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreCustomerRecordStore(db);
    expect(await store.applyTaxIds('cus_test_1', list('txi_a', 1_000), 'absent')).toBe('absent');
    expect(db.docs.size).toBe(0);
    await store.apply('cus_test_1', state(5_000), 'absent', list('txi_a', 5_000));
    expect(await store.markDeleted('cus_test_1', 6_000)).toBe('written');
    const deleted = structuredClone(db.docs.get(DOC));
    const read = await revisionOf(store);
    expect(await store.apply('cus_test_1', state(9_000), read, list('txi_z', 9_000))).toBe('stale');
    expect(await store.applyTaxIds('cus_test_1', list('txi_z', 9_000), read)).toBe('stale');
    expect(db.docs.get(DOC)).toEqual(deleted);
  });

  it('writes nothing, and keeps the revision, when the record already holds the fields and the list, whatever revision was read', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreCustomerRecordStore(db);
    await store.apply('cus_test_1', state(1_000), 'absent', list('txi_a', 1_000));
    const read = await revisionOf(store);
    const before = structuredClone(db.docs.get(DOC));
    expect(
      await store.apply('cus_test_1', state(2_000), 'an earlier revision', list('txi_a', 2_000)),
    ).toBe('written');
    expect(await store.applyTaxIds('cus_test_1', list('txi_a', 3_000), 'an earlier revision')).toBe(
      'written',
    );
    expect(db.docs.get(DOC)).toEqual(before); // not even the times change
    expect(await revisionOf(store)).toBe(read);
    // a different list, or different fields, still need the revision
    expect(await store.applyTaxIds('cus_test_1', list('txi_b', 4_000), 'an earlier revision')).toBe(
      'conflict',
    );
    expect(await store.apply('cus_test_1', state(5_000, 'exempt'), 'an earlier revision')).toBe(
      'conflict',
    );
  });

  describe('a write that changes any one stored field is made, and one that changes none is not', () => {
    const base = state(1_000);
    const baseList: TaxIdsState = {
      firebaseUid: 'user_1',
      taxIds: [
        { id: 'txi_a', type: 'eu_vat', status: 'verified' },
        { id: 'txi_b', type: 'gb_vat', status: 'pending' },
      ],
      taxIdsTruncated: false,
      taxIdsObservedAt: 1_000,
    };
    const fieldChanges: [string, CustomerRecordState][] = [
      ['firebaseUid', { ...base, firebaseUid: 'user_2' }],
      ['taxExempt to exempt', { ...base, taxExempt: 'exempt' }],
      ['taxExempt to reverse', { ...base, taxExempt: 'reverse' }],
      ['taxExempt to null', { ...base, taxExempt: null }],
      ['created', { ...base, created: base.created + 1 }],
    ];
    const listChanges: [string, TaxIdsState][] = [
      ['the list user id', { ...baseList, firebaseUid: 'user_2' }],
      [
        'a tax ID id',
        {
          ...baseList,
          taxIds: [
            { id: 'txi_z', type: 'eu_vat', status: 'verified' },
            ...baseList.taxIds.slice(1),
          ],
        },
      ],
      [
        'a tax ID type',
        {
          ...baseList,
          taxIds: [
            { id: 'txi_a', type: 'au_abn', status: 'verified' },
            ...baseList.taxIds.slice(1),
          ],
        },
      ],
      [
        'a tax ID status',
        {
          ...baseList,
          taxIds: [
            { id: 'txi_a', type: 'eu_vat', status: 'unverified' },
            ...baseList.taxIds.slice(1),
          ],
        },
      ],
      [
        'a tax ID status to null',
        {
          ...baseList,
          taxIds: [{ id: 'txi_a', type: 'eu_vat', status: null }, ...baseList.taxIds.slice(1)],
        },
      ],
      [
        'one more tax ID',
        {
          ...baseList,
          taxIds: [...baseList.taxIds, { id: 'txi_c', type: 'eu_vat', status: 'pending' }],
        },
      ],
      ['one tax ID fewer', { ...baseList, taxIds: baseList.taxIds.slice(1) }],
      ['truncated', { ...baseList, taxIdsTruncated: true }],
    ];
    const seeded = async () => {
      const db = createFakePaymentDb();
      const store = createFirestoreCustomerRecordStore(db);
      await store.apply('cus_test_1', base, 'absent', baseList);
      return {
        db,
        store,
        revision: await revisionOf(store),
        before: structuredClone(db.docs.get(DOC)),
      };
    };

    it.each(fieldChanges)('writes when only %s changes', async (_name, changed) => {
      const t = await seeded();
      expect(await t.store.apply('cus_test_1', changed, 'an earlier revision', baseList)).toBe(
        'conflict',
      );
      expect(t.db.docs.get(DOC)).toEqual(t.before);
      expect(await t.store.apply('cus_test_1', changed, t.revision, baseList)).toBe('written');
      expect(t.db.docs.get(DOC)).not.toEqual(t.before);
      expect(await revisionOf(t.store)).not.toBe(t.revision);
    });

    it.each(listChanges)(
      'writes when only %s changes, with the customer fields and on its own',
      async (_name, changed) => {
        const t = await seeded();
        expect(await t.store.apply('cus_test_1', base, 'an earlier revision', changed)).toBe(
          'conflict',
        );
        expect(await t.store.applyTaxIds('cus_test_1', changed, 'an earlier revision')).toBe(
          'conflict',
        );
        expect(t.db.docs.get(DOC)).toEqual(t.before);
        expect(await t.store.applyTaxIds('cus_test_1', changed, t.revision)).toBe('written');
        expect(t.db.docs.get(DOC)).not.toEqual(t.before);
        expect(await revisionOf(t.store)).not.toBe(t.revision);
        const again = await seeded();
        expect(await again.store.apply('cus_test_1', base, again.revision, changed)).toBe(
          'written',
        );
        expect(again.db.docs.get(DOC)).not.toEqual(again.before);
      },
    );

    it('writes a list into a record that has none, and a customer into a record with no fields', async () => {
      const db = createFakePaymentDb();
      const store = createFirestoreCustomerRecordStore(db);
      await store.apply('cus_test_1', base, 'absent');
      expect(await store.apply('cus_test_1', base, 'an earlier revision', baseList)).toBe(
        'conflict',
      );
      expect(await store.apply('cus_test_1', base, await revisionOf(store), baseList)).toBe(
        'written',
      );
      expect(db.docs.get(DOC)).toMatchObject({ taxIds: baseList.taxIds });
    });

    it('does not skip a write for a deleted record', async () => {
      const t = await seeded();
      await t.store.markDeleted('cus_test_1', 2_000);
      const deleted = structuredClone(t.db.docs.get(DOC));
      expect(await t.store.apply('cus_test_1', base, await revisionOf(t.store), baseList)).toBe(
        'stale',
      );
      expect(await t.store.applyTaxIds('cus_test_1', baseList, await revisionOf(t.store))).toBe(
        'stale',
      );
      expect(t.db.docs.get(DOC)).toEqual(deleted);
    });

    it('makes no write and no revision change when nothing differs but the times', async () => {
      const t = await seeded();
      const later = { ...baseList, taxIdsObservedAt: 9_000 };
      expect(
        await t.store.apply(
          'cus_test_1',
          { ...base, observedAt: 9_000 },
          'an earlier revision',
          later,
        ),
      ).toBe('written');
      expect(await t.store.apply('cus_test_1', { ...base, observedAt: 9_000 }, t.revision)).toBe(
        'written',
      );
      expect(await t.store.applyTaxIds('cus_test_1', later, 'an earlier revision')).toBe('written');
      expect(t.db.docs.get(DOC)).toEqual(t.before);
      expect(await revisionOf(t.store)).toBe(t.revision);
    });
  });

  it('lets only one of several simultaneous writes to one customer win each round', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreCustomerRecordStore(db);
    await store.apply('cus_test_1', state(1_000), 'absent');
    const read = await revisionOf(store);
    const answers = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        i % 2 === 0
          ? store.apply('cus_test_1', state(2_000 + i, 'exempt'), read, list(`txi_${String(i)}`, i))
          : store.applyTaxIds('cus_test_1', list(`txi_${String(i)}`, i), read),
      ),
    );
    expect(answers.filter((a) => a === 'written')).toHaveLength(1);
    expect(answers.filter((a) => a === 'conflict')).toHaveLength(19);
  });
});
