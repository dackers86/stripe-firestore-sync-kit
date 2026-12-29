import { describe, expect, it } from 'vitest';
import { createFirestoreInvoiceStore } from '../src/invoices/firestore-invoice-store.js';
import type { InvoiceState } from '../src/invoices/types.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';
import { apply } from './support/upsert.js';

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

describe('createFirestoreInvoiceStore: keepPaymentAction', () => {
  const OPEN: InvoiceState = { ...STATE, status: 'open', amountPaid: 0 };

  it('keeps the stored flag, and never stores the instruction itself', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreInvoiceStore(db);
    await apply(store, 'in_test_1', { ...OPEN, paymentActionRequired: true });
    await apply(store, 'in_test_1', {
      ...OPEN,
      amountDue: 2500,
      observedAt: 2_000,
      keepPaymentAction: true,
    });
    const doc = db.docs.get('stripeInvoices/in_test_1');
    expect(doc).toMatchObject({ amountDue: 2500, paymentActionRequired: true });
    expect(doc).not.toHaveProperty('keepPaymentAction');
  });

  it('stores the given flag when nothing is stored yet, and without the instruction', async () => {
    const db = createFakePaymentDb();
    await apply(createFirestoreInvoiceStore(db), 'in_test_1', {
      ...OPEN,
      keepPaymentAction: true,
    });
    expect(db.docs.get('stripeInvoices/in_test_1')).toMatchObject({ paymentActionRequired: false });
  });

  it('writes the given flag when the instruction is not set', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreInvoiceStore(db);
    await apply(store, 'in_test_1', { ...OPEN, paymentActionRequired: true });
    await apply(store, 'in_test_1', { ...OPEN, observedAt: 2_000 });
    expect(db.docs.get('stripeInvoices/in_test_1')).toMatchObject({ paymentActionRequired: false });
  });
});

describe('createFirestoreInvoiceStore', () => {
  it('writes the invoice under its id and answers written', async () => {
    const db = createFakePaymentDb();
    expect(await apply(createFirestoreInvoiceStore(db), 'in_test_1', STATE)).toBe('written');
    expect(db.docs.get('stripeInvoices/in_test_1')).toEqual({
      ...STATE,
      revision: expect.any(String) as unknown,
    });
  });

  it('writes the same state twice without changing it', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreInvoiceStore(db);
    await apply(store, 'in_test_1', STATE);
    await apply(store, 'in_test_1', STATE);
    expect(db.docs.size).toBe(1);
    expect(db.docs.get('stripeInvoices/in_test_1')).toEqual({
      ...STATE,
      revision: expect.any(String) as unknown,
    });
  });

  it('writes only on the revision read before the fetch, whatever the times say', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreInvoiceStore(db);
    const first = await store.revision('in_test_1');
    await apply(store, 'in_test_1', { ...STATE, status: 'open', observedAt: 2_000 });
    const late = { ...STATE, status: 'draft', observedAt: 9_000 };
    expect(await store.apply('in_test_1', late, first)).toBe('conflict');
    expect(db.docs.get('stripeInvoices/in_test_1')?.['status']).toBe('open');
    expect(await apply(store, 'in_test_1', { ...late, observedAt: 1 })).toBe('written');
  });

  it.each(['paid', 'void'])(
    'writes %s over an unfinished invoice whatever the revision, and never leaves it',
    async (status) => {
      const db = createFakePaymentDb();
      const store = createFirestoreInvoiceStore(db);
      await apply(store, 'in_test_1', { ...STATE, status: 'open' });
      expect(await store.apply('in_test_1', { ...STATE, status }, 'earlier')).toBe('written');
      const open = { ...STATE, status: 'open', observedAt: 5_000 };
      expect(await apply(store, 'in_test_1', open)).toBe('stale');
      expect(await store.apply('in_test_1', open, 'earlier')).toBe('stale');
      expect(db.docs.get('stripeInvoices/in_test_1')?.['status']).toBe(status);
    },
  );

  it.each([
    ['paid', 'paid'],
    ['void', 'void'],
    ['paid', 'void'],
    ['void', 'paid'],
  ])('lets the revision decide between a stored %s and a %s', async (stored, incoming) => {
    const db = createFakePaymentDb();
    const store = createFirestoreInvoiceStore(db);
    await apply(store, 'in_test_1', { ...STATE, status: 'open' });
    const before = await store.revision('in_test_1');
    await apply(store, 'in_test_1', { ...STATE, status: stored, amountPaid: 2_000 });
    const late = { ...STATE, status: incoming, amountPaid: 1_000, observedAt: 9_000 };
    expect(await store.apply('in_test_1', late, before)).toBe('conflict');
    expect(db.docs.get('stripeInvoices/in_test_1')).toMatchObject({
      status: stored,
      amountPaid: 2_000,
    });
  });

  it('takes an invoice written without a revision, and sees a later write of that kind', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreInvoiceStore(db);
    db.docs.set('stripeInvoices/in_test_1', { ...STATE, status: 'open', observedAt: 9_000 });
    expect(await apply(store, 'in_test_1', { ...STATE, status: 'open' })).toBe('written');
    const before = await store.revision('in_test_1');
    db.docs.set('stripeInvoices/in_test_1', {
      ...db.docs.get('stripeInvoices/in_test_1'),
      observedAt: 9_999,
    });
    expect(await store.apply('in_test_1', STATE, 'earlier')).toBe('written'); // paid over open
    expect(await store.apply('in_test_1', STATE, before)).toBe('conflict');
  });

  it('lets an open invoice become paid', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreInvoiceStore(db);
    await apply(store, 'in_test_1', { ...STATE, status: 'open', amountPaid: 0 });
    expect(await apply(store, 'in_test_1', STATE)).toBe('written');
    expect(db.docs.get('stripeInvoices/in_test_1')).toMatchObject({
      status: 'paid',
      amountPaid: 1900,
    });
  });

  it('keeps fields it does not own', async () => {
    const db = createFakePaymentDb();
    db.docs.set('stripeInvoices/in_test_1', { ...STATE, observedAt: 500, note: 'kept' });
    await apply(createFirestoreInvoiceStore(db), 'in_test_1', STATE);
    expect(db.docs.get('stripeInvoices/in_test_1')?.['note']).toBe('kept');
  });

  it('removes a preview only on the revision read before the fetch, and answers absent when none is stored', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreInvoiceStore(db);
    const preview = { ...STATE, status: 'upcoming' };
    expect(await store.removePreview('upcoming_sub_test_1', 'absent')).toBe('absent');
    await apply(store, 'upcoming_sub_test_1', preview);
    const before = await store.revision('upcoming_sub_test_1');
    await apply(store, 'upcoming_sub_test_1', { ...preview, amountDue: 2_900 });
    expect(await store.removePreview('upcoming_sub_test_1', before)).toBe('conflict');
    expect(db.docs.get('stripeInvoices/upcoming_sub_test_1')?.['amountDue']).toBe(2_900);
    const now = await store.revision('upcoming_sub_test_1');
    expect(await store.removePreview('upcoming_sub_test_1', now)).toBe('removed');
    expect(db.docs.has('stripeInvoices/upcoming_sub_test_1')).toBe(false);
    expect(await apply(store, 'upcoming_sub_test_1', preview)).toBe('written');
  });

  it('never removes an invoice that is not a preview', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreInvoiceStore(db);
    await apply(store, 'in_test_1', STATE);
    expect(await store.removePreview('in_test_1', await store.revision('in_test_1'))).toBe('stale');
    expect(db.docs.has('stripeInvoices/in_test_1')).toBe(true);
  });

  it('refuses a bad collection name, a bad id or a bad database, and lets a failing commit reach the caller', async () => {
    const db = createFakePaymentDb();
    expect(() => createFirestoreInvoiceStore(db, { collection: '../x' })).toThrow(TypeError);
    expect(() => createFirestoreInvoiceStore({} as never)).toThrow(TypeError);
    await expect(createFirestoreInvoiceStore(db).apply('a/b', STATE, 'absent')).rejects.toThrow(
      TypeError,
    );
    await expect(createFirestoreInvoiceStore(db).revision('a/b')).rejects.toThrow(TypeError);
    await expect(createFirestoreInvoiceStore(db).removePreview('a/b', 'absent')).rejects.toThrow(
      TypeError,
    );
    db.failNextCommit = new Error('store down');
    await expect(
      createFirestoreInvoiceStore(db).apply('in_test_1', STATE, 'absent'),
    ).rejects.toThrow('store down');
    expect(db.docs.size).toBe(0);
  });
});
