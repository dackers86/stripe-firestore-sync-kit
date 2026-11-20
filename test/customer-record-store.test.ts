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
