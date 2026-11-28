import { describe, expect, it } from 'vitest';
import { createFirestorePaymentFlagStore } from '../../src/payments/firestore-payment-flags.js';
import { createFirestorePaymentStore } from '../../src/payments/firestore-payment-store.js';
import { createPaymentHandlers } from '../../src/payments/handlers.js';
import { createFirestoreInvoiceStore } from '../../src/invoices/firestore-invoice-store.js';
import type { PaymentState } from '../../src/payments/types.js';
import { emulatorDb, uniqueCollection } from './support.js';
import { apply, applyFlags } from '../support/upsert.js';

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
  it('takes a payment from processing to succeeded, refuses an earlier revision and never moves a finished payment back', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('payments');
    const store = createFirestorePaymentStore(db, { collection });
    const first = await store.revision('pi_test_1');
    expect(await apply(store, 'pi_test_1', PAYMENT)).toBe('written');
    const late = { ...PAYMENT, status: 'requires_action', observedAt: 9_000 };
    expect(await store.apply('pi_test_1', late, first)).toBe('conflict');
    expect(await store.apply('pi_test_1', { ...PAYMENT, status: 'succeeded' }, first)).toBe(
      'written',
    );
    expect(await apply(store, 'pi_test_1', late)).toBe('stale');
    expect((await db.collection(collection).doc('pi_test_1').get()).data()).toMatchObject({
      status: 'succeeded',
    });
  });

  it('accepts one of two writes made from the same revision, and lets the revision decide between two finished states', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('payments');
    const store = createFirestorePaymentStore(db, { collection });
    for (const [id, statuses] of [
      ['pi_test_1', ['processing', 'requires_action']],
      ['pi_test_2', ['succeeded', 'canceled']],
    ] as const) {
      await apply(store, id, PAYMENT);
      if (id === 'pi_test_2') await apply(store, id, { ...PAYMENT, status: 'succeeded' });
      const revision = await store.revision(id);
      const results = await Promise.all(
        statuses.map((status) => store.apply(id, { ...PAYMENT, status }, revision)),
      );
      expect([...results].sort()).toEqual(['conflict', 'written']);
      expect((await db.collection(collection).doc(id).get()).data()?.['status']).toBe(
        statuses[results.indexOf('written')],
      );
    }
  });

  it('ends in the newer state when a slow payment handler with a clock far ahead overlaps a later one', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('payments');
    let status = 'processing';
    let during: (() => Promise<unknown>) | undefined;
    const handlers = (offset: number) =>
      createPaymentHandlers({
        erased: false,
        payments: createFirestorePaymentStore(db, { collection }),
        now: () => Date.now() + offset,
        stripe: {
          paymentIntents: {
            retrieve: async (id) => {
              const seen = status;
              const run = during;
              during = undefined;
              await run?.();
              return {
                id,
                status: seen,
                amount: 100,
                currency: 'eur',
                livemode: false,
                created: 1,
                customer: null,
                metadata: { firebaseUid: 'user_test_1' },
              };
            },
          },
        },
      })['payment_intent.succeeded'];
    const event = {
      id: 'evt_test_1',
      type: 'payment_intent.succeeded',
      livemode: false,
      data: { object: { id: 'pi_test_1' } },
    };
    await handlers(0)?.(event);
    during = async () => {
      status = 'requires_action';
      await handlers(0)?.(event);
    };
    await handlers(3_600_000)?.(event);
    expect((await db.collection(collection).doc('pi_test_1').get()).data()).toMatchObject({
      status: 'requires_action',
    });
  }, 60_000);

  it('keeps the flags that other events set when the payment state is written again', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('payments');
    const payments = createFirestorePaymentStore(db, { collection });
    const flags = createFirestorePaymentFlagStore(db, { collection });
    await apply(payments, 'pi_test_1', PAYMENT);
    expect(
      await applyFlags(flags, 'pi_test_1', {
        refunded: true,
        amountRefunded: 500,
        fullyRefunded: false,
        disputed: true,
      }),
    ).toBe('written');
    await apply(payments, 'pi_test_1', { ...PAYMENT, status: 'succeeded' });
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
    await apply(createFirestorePaymentStore(db, { collection }), 'pi_test_1', PAYMENT);
    await applyFlags(createFirestorePaymentFlagStore(db, { collection }), 'pi_test_1', {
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
    await apply(createFirestoreInvoiceStore(db, { collection: invoices }), 'in_test_1', {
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

  it('keeps a later upcoming preview over a write made from an earlier revision', async () => {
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
    expect(await apply(store, 'upcoming_sub_test_1', preview(100, 1_000))).toBe('written');
    const before = await store.revision('upcoming_sub_test_1');
    expect(await apply(store, 'upcoming_sub_test_1', preview(300, 1_000))).toBe('written');
    expect(await store.apply('upcoming_sub_test_1', preview(200, 9_000), before)).toBe('conflict');
    expect((await db.collection(invoices).doc('upcoming_sub_test_1').get()).data()).toMatchObject({
      amountDue: 300,
      status: 'upcoming',
    });
  });
});
