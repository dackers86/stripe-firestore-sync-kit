import { describe, expect, it } from 'vitest';
import { createFirestorePaymentFlagStore } from '../src/payments/firestore-payment-flags.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';

const BASE = { status: 'succeeded', amount: 1900, currency: 'gbp', firebaseUid: 'user_test_1' };

describe('createFirestorePaymentFlagStore', () => {
  it('sets refund flags on an existing payment and keeps its other fields', async () => {
    const db = createFakePaymentDb();
    db.docs.set('stripePayments/pi_test_1', { ...BASE });
    const store = createFirestorePaymentFlagStore(db);
    expect(
      await store.applyFlags('pi_test_1', {
        refunded: true,
        amountRefunded: 500,
        fullyRefunded: false,
      }),
    ).toBe('written');
    expect(db.docs.get('stripePayments/pi_test_1')).toEqual({
      ...BASE,
      refunded: true,
      amountRefunded: 500,
      fullyRefunded: false,
    });
  });

  it('answers missing and writes nothing when the payment document does not exist', async () => {
    const db = createFakePaymentDb();
    expect(
      await createFirestorePaymentFlagStore(db).applyFlags('pi_test_1', { disputed: true }),
    ).toBe('missing');
    expect(db.docs.size).toBe(0);
  });

  it('without a refund observation time a smaller refund amount or a false flag still never replaces a larger or true one', async () => {
    const db = createFakePaymentDb();
    db.docs.set('stripePayments/pi_test_1', { ...BASE });
    const store = createFirestorePaymentFlagStore(db);
    await store.applyFlags('pi_test_1', {
      refunded: true,
      amountRefunded: 1900,
      fullyRefunded: true,
    });
    await store.applyFlags('pi_test_1', {
      refunded: true,
      amountRefunded: 500,
      fullyRefunded: false,
    });
    expect(db.docs.get('stripePayments/pi_test_1')).toMatchObject({
      amountRefunded: 1900,
      fullyRefunded: true,
      refunded: true,
    });
  });

  it('writes the same flags twice without changing the document, and keeps the dispute flag with refund flags', async () => {
    const db = createFakePaymentDb();
    db.docs.set('stripePayments/pi_test_1', { ...BASE });
    const store = createFirestorePaymentFlagStore(db);
    await store.applyFlags('pi_test_1', { disputed: true });
    const once = structuredClone(db.docs.get('stripePayments/pi_test_1'));
    await store.applyFlags('pi_test_1', { disputed: true });
    expect(db.docs.get('stripePayments/pi_test_1')).toEqual(once);
    await store.applyFlags('pi_test_1', {
      refunded: true,
      amountRefunded: 100,
      fullyRefunded: false,
    });
    expect(db.docs.get('stripePayments/pi_test_1')).toMatchObject({
      disputed: true,
      refunded: true,
    });
  });

  it('refuses a bad collection, a bad id or a bad database, and lets a failing commit reach the caller', async () => {
    const db = createFakePaymentDb();
    db.docs.set('stripePayments/pi_test_1', { ...BASE });
    expect(() => createFirestorePaymentFlagStore(db, { collection: '../x' })).toThrow(TypeError);
    expect(() => createFirestorePaymentFlagStore({} as never)).toThrow(TypeError);
    await expect(
      createFirestorePaymentFlagStore(db).applyFlags('a/b', { disputed: true }),
    ).rejects.toThrow(TypeError);
    db.failNextCommit = new Error('store down');
    await expect(
      createFirestorePaymentFlagStore(db).applyFlags('pi_test_1', { disputed: true }),
    ).rejects.toThrow('store down');
    expect(db.docs.get('stripePayments/pi_test_1')).toEqual(BASE);
  });
});
