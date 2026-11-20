import { describe, expect, it } from 'vitest';
import { createFirestoreInvoiceStore } from '../src/invoices/firestore-invoice-store.js';
import type { InvoiceState } from '../src/invoices/types.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';

const STATE: InvoiceState = {
  status: 'paid',
  amountDue: 1900,
  amountPaid: 1900,
  currency: 'gbp',
  firebaseUid: 'user_test_1',
  customerId: 'cus_test_1',
  subscriptionId: 'sub_test_1',
  paymentActionRequired: false,
  created: 1_798_765_000,
  observedAt: 1_000,
};

describe('createFirestoreInvoiceStore', () => {
  it('writes the invoice under its id and answers written', async () => {
    const db = createFakePaymentDb();
    expect(await createFirestoreInvoiceStore(db).apply('in_test_1', STATE)).toBe('written');
    expect(db.docs.get('stripeInvoices/in_test_1')).toEqual(STATE);
  });

  it('writes the same state twice without changing it', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreInvoiceStore(db);
    await store.apply('in_test_1', STATE);
    await store.apply('in_test_1', STATE);
    expect(db.docs.size).toBe(1);
    expect(db.docs.get('stripeInvoices/in_test_1')).toEqual(STATE);
  });

  it('refuses to overwrite newer state with an older observation', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreInvoiceStore(db);
    await store.apply('in_test_1', { ...STATE, status: 'open', observedAt: 2_000 });
    expect(await store.apply('in_test_1', { ...STATE, status: 'draft', observedAt: 1_500 })).toBe(
      'stale',
    );
    expect(db.docs.get('stripeInvoices/in_test_1')?.['status']).toBe('open');
  });

  it('never moves a paid or void invoice back, even with a later observation', async () => {
    for (const final of ['paid', 'void']) {
      const db = createFakePaymentDb();
      const store = createFirestoreInvoiceStore(db);
      await store.apply('in_test_1', { ...STATE, status: final });
      expect(await store.apply('in_test_1', { ...STATE, status: 'open', observedAt: 5_000 })).toBe(
        'stale',
      );
      expect(db.docs.get('stripeInvoices/in_test_1')?.['status']).toBe(final);
    }
  });

  it('lets an open invoice become paid', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreInvoiceStore(db);
    await store.apply('in_test_1', { ...STATE, status: 'open', amountPaid: 0 });
    expect(await store.apply('in_test_1', { ...STATE, observedAt: 2_000 })).toBe('written');
    expect(db.docs.get('stripeInvoices/in_test_1')).toMatchObject({
      status: 'paid',
      amountPaid: 1900,
    });
  });

  it('keeps fields it does not own', async () => {
    const db = createFakePaymentDb();
    db.docs.set('stripeInvoices/in_test_1', { ...STATE, observedAt: 500, note: 'kept' });
    await createFirestoreInvoiceStore(db).apply('in_test_1', STATE);
    expect(db.docs.get('stripeInvoices/in_test_1')?.['note']).toBe('kept');
  });

  it('refuses a bad collection name, a bad id or a bad database, and lets a failing commit reach the caller', async () => {
    const db = createFakePaymentDb();
    expect(() => createFirestoreInvoiceStore(db, { collection: '../x' })).toThrow(TypeError);
    expect(() => createFirestoreInvoiceStore({} as never)).toThrow(TypeError);
    await expect(createFirestoreInvoiceStore(db).apply('a/b', STATE)).rejects.toThrow(TypeError);
    db.failNextCommit = new Error('store down');
    await expect(createFirestoreInvoiceStore(db).apply('in_test_1', STATE)).rejects.toThrow(
      'store down',
    );
    expect(db.docs.size).toBe(0);
  });
});
