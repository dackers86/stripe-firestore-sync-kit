import { describe, expect, it } from 'vitest';
import { createFirestorePaymentStore } from '../src/payments/firestore-payment-store.js';
import type { PaymentState } from '../src/payments/types.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';
import { apply } from './support/upsert.js';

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
    expect(await apply(createFirestorePaymentStore(db), 'pi_test_1', STATE)).toBe('written');
    expect(db.docs.get('stripePayments/pi_test_1')).toEqual({
      ...STATE,
      revision: expect.any(String) as unknown,
    });
  });

  it('writes the same state twice without changing it (idempotent)', async () => {
    const db = createFakePaymentDb();
    const store = createFirestorePaymentStore(db);
    await apply(store, 'pi_test_1', STATE);
    await apply(store, 'pi_test_1', STATE);
    expect(db.docs.size).toBe(1);
    expect(db.docs.get('stripePayments/pi_test_1')).toEqual({
      ...STATE,
      revision: expect.any(String) as unknown,
    });
  });

  it('writes only on the revision read before the fetch, whatever the times say', async () => {
    const db = createFakePaymentDb();
    const store = createFirestorePaymentStore(db);
    const first = await store.revision('pi_test_1');
    await apply(store, 'pi_test_1', { ...STATE, status: 'processing', observedAt: 2_000 });
    const late = { ...STATE, status: 'requires_action', observedAt: 9_000 };
    expect(await store.apply('pi_test_1', late, first)).toBe('conflict');
    expect(db.docs.get('stripePayments/pi_test_1')?.['status']).toBe('processing');
    // an earlier time on the current revision is the newer state
    expect(await apply(store, 'pi_test_1', { ...late, observedAt: 1 })).toBe('written');
  });

  it.each(['succeeded', 'canceled'])(
    'writes %s over an unfinished payment whatever the revision, and never leaves it',
    async (status) => {
      const db = createFakePaymentDb();
      const store = createFirestorePaymentStore(db);
      await apply(store, 'pi_test_1', { ...STATE, status: 'processing' });
      expect(await store.apply('pi_test_1', { ...STATE, status }, 'earlier')).toBe('written');
      for (const unfinished of ['processing', 'requires_payment_method']) {
        const state = { ...STATE, status: unfinished, observedAt: 5_000 };
        expect(await apply(store, 'pi_test_1', state)).toBe('stale');
        expect(await store.apply('pi_test_1', state, 'earlier')).toBe('stale');
      }
      expect(db.docs.get('stripePayments/pi_test_1')?.['status']).toBe(status);
    },
  );

  it.each([
    ['succeeded', 'succeeded'],
    ['canceled', 'canceled'],
    ['succeeded', 'canceled'],
    ['canceled', 'succeeded'],
  ])('lets the revision decide between a stored %s and a %s', async (stored, incoming) => {
    const db = createFakePaymentDb();
    const store = createFirestorePaymentStore(db);
    await apply(store, 'pi_test_1', { ...STATE, status: 'processing' });
    const before = await store.revision('pi_test_1');
    await apply(store, 'pi_test_1', { ...STATE, status: stored, amount: 2_000 });
    const late = { ...STATE, status: incoming, amount: 1_000, observedAt: 9_000 };
    expect(await store.apply('pi_test_1', late, before)).toBe('conflict');
    expect(db.docs.get('stripePayments/pi_test_1')).toMatchObject({
      status: stored,
      amount: 2_000,
    });
    expect(await apply(store, 'pi_test_1', late)).toBe('written');
  });

  it('takes a payment written without a revision, and sees a later write of that kind', async () => {
    const db = createFakePaymentDb();
    const store = createFirestorePaymentStore(db);
    db.docs.set('stripePayments/pi_test_1', { ...STATE, status: 'processing', observedAt: 9_000 });
    expect(await apply(store, 'pi_test_1', { ...STATE, status: 'processing' })).toBe('written');
    const before = await store.revision('pi_test_1');
    // an earlier version of the kit merges its state and leaves the revision
    db.docs.set('stripePayments/pi_test_1', {
      ...db.docs.get('stripePayments/pi_test_1'),
      observedAt: 9_999,
    });
    expect(await store.apply('pi_test_1', { ...STATE, status: 'processing' }, before)).toBe(
      'conflict',
    );
  });

  it('keeps its revision when another writer adds flags to the document', async () => {
    const db = createFakePaymentDb();
    const store = createFirestorePaymentStore(db);
    await apply(store, 'pi_test_1', STATE);
    const before = await store.revision('pi_test_1');
    db.docs.set('stripePayments/pi_test_1', {
      ...db.docs.get('stripePayments/pi_test_1'),
      refunded: true,
    });
    expect(await store.revision('pi_test_1')).toBe(before);
  });

  it('lets a failed attempt be followed by a later success', async () => {
    const db = createFakePaymentDb();
    const store = createFirestorePaymentStore(db);
    await apply(store, 'pi_test_1', { ...STATE, status: 'requires_payment_method' });
    expect(await apply(store, 'pi_test_1', STATE)).toBe('written');
    expect(db.docs.get('stripePayments/pi_test_1')?.['status']).toBe('succeeded');
  });

  it('keeps fields it does not own, such as flags set by other events', async () => {
    const db = createFakePaymentDb();
    db.docs.set('stripePayments/pi_test_1', { ...STATE, observedAt: 500, refunded: true });
    await apply(createFirestorePaymentStore(db), 'pi_test_1', STATE);
    expect(db.docs.get('stripePayments/pi_test_1')?.['refunded']).toBe(true);
  });

  it('uses the collection it was given and refuses a bad collection name or a bad payment id', async () => {
    const db = createFakePaymentDb();
    await apply(createFirestorePaymentStore(db, { collection: 'payments' }), 'pi_test_1', STATE);
    expect([...db.docs.keys()]).toEqual(['payments/pi_test_1']);
    expect(() => createFirestorePaymentStore(db, { collection: '../x' })).toThrow(TypeError);
    await expect(createFirestorePaymentStore(db).apply('a/b', STATE, 'absent')).rejects.toThrow(
      TypeError,
    );
    await expect(createFirestorePaymentStore(db).revision('a/b')).rejects.toThrow(TypeError);
    expect(() => createFirestorePaymentStore({} as never)).toThrow(TypeError);
  });

  it('lets a failing commit reach the caller and writes nothing', async () => {
    const db = createFakePaymentDb();
    db.failNextCommit = new Error('store down');
    await expect(
      createFirestorePaymentStore(db).apply('pi_test_1', STATE, 'absent'),
    ).rejects.toThrow('store down');
    expect(db.docs.size).toBe(0);
  });
});
