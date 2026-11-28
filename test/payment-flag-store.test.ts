import { describe, expect, it } from 'vitest';
import { createFirestorePaymentFlagStore } from '../src/payments/firestore-payment-flags.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';
import { applyFlags } from './support/upsert.js';

const NONE = { refund: 'absent', dispute: 'absent' };
const BASE = { status: 'succeeded', amount: 1900, currency: 'gbp', firebaseUid: 'user_test_1' };

describe('createFirestorePaymentFlagStore', () => {
  it('sets refund flags on an existing payment and keeps its other fields', async () => {
    const db = createFakePaymentDb();
    db.docs.set('stripePayments/pi_test_1', { ...BASE });
    const store = createFirestorePaymentFlagStore(db);
    expect(
      await applyFlags(store, 'pi_test_1', {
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
      await applyFlags(createFirestorePaymentFlagStore(db), 'pi_test_1', { disputed: true }),
    ).toBe('missing');
    expect(db.docs.size).toBe(0);
  });

  it('without a refund observation time a smaller refund amount or a false flag still never replaces a larger or true one', async () => {
    const db = createFakePaymentDb();
    db.docs.set('stripePayments/pi_test_1', { ...BASE });
    const store = createFirestorePaymentFlagStore(db);
    await applyFlags(store, 'pi_test_1', {
      refunded: true,
      amountRefunded: 1900,
      fullyRefunded: true,
    });
    await applyFlags(store, 'pi_test_1', {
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
    await applyFlags(store, 'pi_test_1', { disputed: true });
    const once = structuredClone(db.docs.get('stripePayments/pi_test_1'));
    await applyFlags(store, 'pi_test_1', { disputed: true });
    expect(db.docs.get('stripePayments/pi_test_1')).toEqual(once);
    await applyFlags(store, 'pi_test_1', {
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
      createFirestorePaymentFlagStore(db).applyFlags('a/b', { disputed: true }, NONE),
    ).rejects.toThrow(TypeError);
    db.failNextCommit = new Error('store down');
    await expect(
      createFirestorePaymentFlagStore(db).applyFlags('pi_test_1', { disputed: true }, NONE),
    ).rejects.toThrow('store down');
    expect(db.docs.get('stripePayments/pi_test_1')).toEqual(BASE);
  });

  it('writes an ordered group only on its own revision, and the other group does not disturb it', async () => {
    const db = createFakePaymentDb();
    db.docs.set('stripePayments/pi_test_1', { ...BASE });
    const store = createFirestorePaymentFlagStore(db);
    const before = await store.revision('pi_test_1');
    const refund = { amountRefunded: 100, refundObservedAt: 5 };
    const dispute = { disputed: true, dispute: { status: 'won', observedAt: 5 } };
    expect(await store.applyFlags('pi_test_1', refund, before)).toBe('written');
    expect(await store.applyFlags('pi_test_1', dispute, before)).toBe('written');
    for (const late of [
      { amountRefunded: 900, refundObservedAt: 9_000 },
      { disputed: true, dispute: { status: 'lost', observedAt: 9_000 } },
    ]) {
      expect(await store.applyFlags('pi_test_1', late, before)).toBe('conflict');
    }
    expect(db.docs.get('stripePayments/pi_test_1')).toMatchObject({
      amountRefunded: 100,
      disputeStatus: 'won',
    });
    // a flag that only goes up needs no revision
    expect(await store.applyFlags('pi_test_1', { disputed: true }, before)).toBe('written');
  });

  it('takes flags written without a revision, and sees a later write of that kind', async () => {
    const db = createFakePaymentDb();
    db.docs.set('stripePayments/pi_test_1', { ...BASE, refundObservedAt: 9_000 });
    const store = createFirestorePaymentFlagStore(db);
    const refund = { amountRefunded: 100, refundObservedAt: 1 };
    const before = await store.revision('pi_test_1');
    // an earlier version of the kit writes its time and leaves no revision
    db.docs.set('stripePayments/pi_test_1', { ...BASE, refundObservedAt: 9_999 });
    expect(await store.applyFlags('pi_test_1', refund, before)).toBe('conflict');
    expect(await applyFlags(store, 'pi_test_1', refund)).toBe('written');
  });

  it('conflicts when the document appeared since its absence was read', async () => {
    const db = createFakePaymentDb();
    const store = createFirestorePaymentFlagStore(db);
    const before = await store.revision('pi_test_1');
    db.docs.set('stripePayments/pi_test_1', { ...BASE });
    const refund = { amountRefunded: 100, refundObservedAt: 1 };
    expect(await store.applyFlags('pi_test_1', refund, before)).toBe('conflict');
  });
});
