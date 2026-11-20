import { describe, expect, it } from 'vitest';
import { createCheckoutSession } from '../../src/checkout/create-session.js';
import { createFirestoreCustomerStore } from '../../src/checkout/firestore-customer-store.js';
import { createFakeStripe } from '../support/fake-stripe.js';
import { emulatorDb, uniqueCollection } from './support.js';

describe('the Firestore customer store on the emulator', () => {
  it('records a customer, reads it back through a second store instance, and keeps the first customer', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('customers');
    expect(
      await createFirestoreCustomerStore(db, { collection }).putIfAbsent('user_1', 'cus_test_1'),
    ).toBe('cus_test_1');
    const restarted = createFirestoreCustomerStore(db, { collection });
    expect(await restarted.get('user_1')).toBe('cus_test_1');
    expect(await restarted.putIfAbsent('user_1', 'cus_test_2')).toBe('cus_test_1');
    expect(await restarted.get('user_2')).toBeUndefined();
    expect((await db.collection(collection).get()).size).toBe(1);
  });

  it('answers one customer, and records one document, when two first writers for one user run at the same time', async () => {
    const db = emulatorDb();
    // Five rounds, each on its own collection and each with three concurrent first writers. The rounds run side by side, so the wait does not
    // grow with their number; the timeout leaves room for the emulator's retries of colliding transactions when the machine is busy.
    await Promise.all(
      Array.from({ length: 5 }, async (_unused, round) => {
        const collection = uniqueCollection('customers');
        const store = createFirestoreCustomerStore(db, { collection });
        const answers = await Promise.all([
          store.putIfAbsent('user_1', 'cus_test_a'),
          store.putIfAbsent('user_1', 'cus_test_b'),
          createFirestoreCustomerStore(db, { collection }).putIfAbsent('user_1', 'cus_test_c'),
        ]);
        expect(new Set(answers).size, `round ${String(round)}`).toBe(1);
        expect(await store.get('user_1')).toBe(answers[0]);
        expect((await db.collection(collection).get()).size).toBe(1);
      }),
    );
  }, 60_000);

  it('lets a second checkout for the same user reuse the customer, also from a new function instance', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('customers');
    const fake = createFakeStripe();
    const make = () =>
      createCheckoutSession({
        stripe: fake.client,
        store: createFirestoreCustomerStore(db, { collection }),
        prices: { price_fakeOne1: 'payment' },
        successUrls: ['https://app.example.test/done'],
        cancelUrls: ['https://app.example.test/back'],
      });
    expect(await make()({ uid: 'uid-fake-001', priceId: 'price_fakeOne1' })).toMatchObject({
      ok: true,
    });
    expect(await make()({ uid: 'uid-fake-001', priceId: 'price_fakeOne1' })).toMatchObject({
      ok: true,
    });
    expect(fake.customerCalls).toHaveLength(1);
    expect(new Set(fake.sessionCalls.map((c) => c.customer)).size).toBe(1);
  });

  it('keeps the document to the user id, the customer id and the time, under a hash of the user id', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('customers');
    await createFirestoreCustomerStore(db, { collection, now: () => 99 }).putIfAbsent(
      'user/with/slashes',
      'cus_test_1',
    );
    const docs = (await db.collection(collection).get()).docs;
    expect(docs).toHaveLength(1);
    expect(docs[0]?.id).toMatch(/^[0-9a-f]{64}$/);
    expect(docs[0]?.data()).toEqual({
      uid: 'user/with/slashes',
      customerId: 'cus_test_1',
      recordedAt: 99,
    });
  });

  it('removes a mapping, answers false for a repeat, and leaves other users and other collections alone', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('customers');
    const other = uniqueCollection('payments');
    await db.collection(other).doc('pi_1').set({ firebaseUid: 'user_1' });
    const store = createFirestoreCustomerStore(db, { collection });
    await store.putIfAbsent('user_1', 'cus_test_1');
    await store.putIfAbsent('user_2', 'cus_test_2');
    expect(await store.remove('user_1')).toBe(true);
    expect(await store.remove('user_1')).toBe(false);
    expect(await store.get('user_1')).toBeUndefined();
    expect(await store.get('user_2')).toBe('cus_test_2');
    expect((await db.collection(other).doc('pi_1').get()).exists).toBe(true);
    const results = await Promise.all([store.remove('user_2'), store.remove('user_2')]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect((await db.collection(collection).get()).size).toBe(0);
  });
});
