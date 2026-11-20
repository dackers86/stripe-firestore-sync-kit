import { describe, expect, it } from 'vitest';
import { createFirestorePaymentFlagStore } from '../../src/payments/firestore-payment-flags.js';
import { createFirestorePaymentStore } from '../../src/payments/firestore-payment-store.js';
import { createFirestoreInvoiceStore } from '../../src/invoices/firestore-invoice-store.js';
import type { PaymentState } from '../../src/payments/types.js';
import { emulatorDb, uniqueCollection } from './support.js';

const PAYMENT: PaymentState = {
  status: 'processing',
  amount: 1900,
  currency: 'eur',
  firebaseUid: 'user_test_1',
  created: 1_798_765_000,
  observedAt: 1_000,
  failureCode: null,
};

describe('payment and invoice documents on the emulator', () => {
  it('takes a payment from processing to succeeded, refuses an older observation and never moves a finished payment back', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('payments');
    const store = createFirestorePaymentStore(db, { collection });
    expect(await store.apply('pi_test_1', PAYMENT)).toBe('written');
    expect(
      await store.apply('pi_test_1', { ...PAYMENT, status: 'succeeded', observedAt: 2_000 }),
    ).toBe('written');
    expect(
      await store.apply('pi_test_1', { ...PAYMENT, status: 'requires_action', observedAt: 1_500 }),
    ).toBe('stale');
    expect(
      await store.apply('pi_test_1', { ...PAYMENT, status: 'processing', observedAt: 9_000 }),
    ).toBe('stale');
    expect((await db.collection(collection).doc('pi_test_1').get()).data()).toMatchObject({
      status: 'succeeded',
    });
  });

  it('keeps the flags that other events set when the payment state is written again', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('payments');
    const payments = createFirestorePaymentStore(db, { collection });
    const flags = createFirestorePaymentFlagStore(db, { collection });
    await payments.apply('pi_test_1', PAYMENT);
    expect(
      await flags.applyFlags('pi_test_1', {
        refunded: true,
        amountRefunded: 500,
        fullyRefunded: false,
        disputed: true,
      }),
    ).toBe('written');
    await payments.apply('pi_test_1', { ...PAYMENT, status: 'succeeded', observedAt: 2_000 });
    expect((await db.collection(collection).doc('pi_test_1').get()).data()).toMatchObject({
      status: 'succeeded',
      refunded: true,
      amountRefunded: 500,
      disputed: true,
    });
  });

  it('keeps the payment fields when a flag is raised', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('payments');
    await createFirestorePaymentStore(db, { collection }).apply('pi_test_1', PAYMENT);
    await createFirestorePaymentFlagStore(db, { collection }).applyFlags('pi_test_1', {
      disputed: true,
    });
    expect((await db.collection(collection).doc('pi_test_1').get()).data()).toMatchObject({
      status: 'processing',
      amount: 1900,
      disputed: true,
    });
  });

  it('keeps the fields it does not own on an invoice document', async () => {
    const db = emulatorDb();
    const invoices = uniqueCollection('invoices');
    await db.collection(invoices).doc('in_test_1').set({
      status: 'open',
      amountDue: 1,
      amountPaid: 0,
      currency: 'eur',
      firebaseUid: 'u',
      created: 1,
      observedAt: 500,
      note: 'kept',
    });
    await createFirestoreInvoiceStore(db, { collection: invoices }).apply('in_test_1', {
      status: 'paid',
      amountDue: 1,
      amountPaid: 1,
      currency: 'eur',
      firebaseUid: 'u',
      paymentActionRequired: false,
      created: 1,
      observedAt: 2_000,
    });
    expect((await db.collection(invoices).doc('in_test_1').get()).data()).toMatchObject({
      note: 'kept',
      status: 'paid',
    });
  });

  it('keeps a later upcoming preview over an earlier one and an earlier fetch never replaces it', async () => {
    const db = emulatorDb();
    const invoices = uniqueCollection('invoices');
    const store = createFirestoreInvoiceStore(db, { collection: invoices });
    const preview = (amountDue: number, observedAt: number) => ({
      status: 'upcoming',
      amountDue,
      amountPaid: 0,
      currency: 'eur',
      firebaseUid: 'u',
      paymentActionRequired: false,
      created: 1,
      observedAt,
    });
    expect(await store.apply('upcoming_sub_test_1', preview(100, 1_000))).toBe('written');
    expect(await store.apply('upcoming_sub_test_1', preview(300, 3_000))).toBe('written');
    expect(await store.apply('upcoming_sub_test_1', preview(200, 2_000))).toBe('stale');
    expect((await db.collection(invoices).doc('upcoming_sub_test_1').get()).data()).toMatchObject({
      amountDue: 300,
      status: 'upcoming',
    });
  });
});
