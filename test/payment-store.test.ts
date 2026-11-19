import { describe, expect, it } from 'vitest';
import { createFirestorePaymentStore } from '../src/payments/firestore-payment-store.js';
import type { PaymentState } from '../src/payments/types.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';

const STATE: PaymentState = {
  status: 'succeeded',
  amount: 1900,
  currency: 'gbp',
  firebaseUid: 'user_test_1',
  customerId: 'cus_test_1',
  created: 1_798_765_000,
  observedAt: 1_000,
  failureCode: null,
};

describe('createFirestorePaymentStore', () => {
  it('writes the payment under its id and answers written', async () => {
    const db = createFakePaymentDb();
    expect(await createFirestorePaymentStore(db).apply('pi_test_1', STATE)).toBe('written');
    expect(db.docs.get('stripePayments/pi_test_1')).toEqual(STATE);
  });

  it('writes the same state twice without changing it (idempotent)', async () => {
    const db = createFakePaymentDb();
    const store = createFirestorePaymentStore(db);
    await store.apply('pi_test_1', STATE);
    await store.apply('pi_test_1', STATE);
    expect(db.docs.size).toBe(1);
    expect(db.docs.get('stripePayments/pi_test_1')).toEqual(STATE);
  });

  it('refuses to overwrite newer state with an older observation', async () => {
    const db = createFakePaymentDb();
    const store = createFirestorePaymentStore(db);
    await store.apply('pi_test_1', { ...STATE, status: 'processing', observedAt: 2_000 });
    expect(
      await store.apply('pi_test_1', { ...STATE, status: 'requires_action', observedAt: 1_500 }),
    ).toBe('stale');
    expect(db.docs.get('stripePayments/pi_test_1')?.['status']).toBe('processing');
  });

  it('never moves a finished payment back to an unfinished state, even with a later observation', async () => {
    const db = createFakePaymentDb();
    const store = createFirestorePaymentStore(db);
    await store.apply('pi_test_1', STATE);
    expect(
      await store.apply('pi_test_1', {
        ...STATE,
        status: 'requires_payment_method',
        observedAt: 5_000,
      }),
    ).toBe('stale');
    expect(db.docs.get('stripePayments/pi_test_1')?.['status']).toBe('succeeded');
  });

  it('lets a failed attempt be followed by a later success', async () => {
    const db = createFakePaymentDb();
    const store = createFirestorePaymentStore(db);
    await store.apply('pi_test_1', {
      ...STATE,
      status: 'requires_payment_method',
      observedAt: 1_000,
    });
    expect(await store.apply('pi_test_1', { ...STATE, observedAt: 2_000 })).toBe('written');
    expect(db.docs.get('stripePayments/pi_test_1')?.['status']).toBe('succeeded');
  });

  it('keeps fields it does not own, such as flags set by other events', async () => {
    const db = createFakePaymentDb();
    db.docs.set('stripePayments/pi_test_1', { ...STATE, observedAt: 500, refunded: true });
    await createFirestorePaymentStore(db).apply('pi_test_1', STATE);
    expect(db.docs.get('stripePayments/pi_test_1')?.['refunded']).toBe(true);
  });

  it('uses the collection it was given and refuses a bad collection name or a bad payment id', async () => {
    const db = createFakePaymentDb();
    await createFirestorePaymentStore(db, { collection: 'payments' }).apply('pi_test_1', STATE);
    expect([...db.docs.keys()]).toEqual(['payments/pi_test_1']);
    expect(() => createFirestorePaymentStore(db, { collection: '../x' })).toThrow(TypeError);
    await expect(createFirestorePaymentStore(db).apply('a/b', STATE)).rejects.toThrow(TypeError);
    expect(() => createFirestorePaymentStore({} as never)).toThrow(TypeError);
  });

  it('lets a failing commit reach the caller and writes nothing', async () => {
    const db = createFakePaymentDb();
    db.failNextCommit = new Error('store down');
    await expect(createFirestorePaymentStore(db).apply('pi_test_1', STATE)).rejects.toThrow(
      'store down',
    );
    expect(db.docs.size).toBe(0);
  });
});
