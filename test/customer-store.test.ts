import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createCheckoutSession } from '../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createFirestoreCustomerStore } from '../src/checkout/firestore-customer-store.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';
import { createFakeStripe } from './support/fake-stripe.js';

const hashOf = (uid: string): string => createHash('sha256').update(uid).digest('hex');

describe('customer stores: removing one user leaves the other', () => {
  it.each([
    ['memory', () => createMemoryCustomerStore()],
    ['Firestore', () => createFirestoreCustomerStore(createFakePaymentDb())],
  ])(
    '%s store: removing the mapping of user B keeps the mapping of user A',
    async (_name, make) => {
      const store = make();
      await store.putIfAbsent('user_a', 'cus_test_a');
      await store.putIfAbsent('user_b', 'cus_test_b');
      expect(await store.remove('user_b')).toBe(true);
      expect(await store.get('user_a')).toBe('cus_test_a');
      expect(await store.get('user_b')).toBeUndefined();
      expect(await store.remove('user_b')).toBe(false);
    },
  );
});

describe('createFirestoreCustomerStore', () => {
  it('records a customer for a user, reads it back, and answers undefined for a user with none', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreCustomerStore(db);
    expect(await store.get('user_1')).toBeUndefined();
    expect(await store.putIfAbsent('user_1', 'cus_test_1')).toBe('cus_test_1');
    expect(await store.get('user_1')).toBe('cus_test_1');
    expect(await store.get('user_2')).toBeUndefined();
  });

  it('keeps the first customer: a second putIfAbsent answers the recorded one and changes nothing', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreCustomerStore(db);
    await store.putIfAbsent('user_1', 'cus_test_1');
    expect(await store.putIfAbsent('user_1', 'cus_test_2')).toBe('cus_test_1');
    expect(await store.get('user_1')).toBe('cus_test_1');
    expect([...db.docs.values()]).toHaveLength(1);
  });

  it('answers the same customer to two first writers that run at the same time', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreCustomerStore(db);
    const answers = await Promise.all([
      store.putIfAbsent('user_1', 'cus_test_1'),
      store.putIfAbsent('user_1', 'cus_test_2'),
    ]);
    expect(new Set(answers).size).toBe(1);
    expect(await store.get('user_1')).toBe(answers[0]);
  });

  it('keeps the mapping across a restart: a new store on the same database still knows the customer', async () => {
    const db = createFakePaymentDb();
    await createFirestoreCustomerStore(db).putIfAbsent('user_1', 'cus_test_1');
    expect(await createFirestoreCustomerStore(db).get('user_1')).toBe('cus_test_1');
  });

  it('keys the document by a hash of the user id and keeps only the user id, the customer id and the time', async () => {
    const db = createFakePaymentDb();
    await createFirestoreCustomerStore(db, { now: () => 1_234 }).putIfAbsent(
      'user/with/slashes',
      'cus_test_1',
    );
    expect([...db.docs.keys()]).toEqual([`stripeCustomers/${hashOf('user/with/slashes')}`]);
    expect([...db.docs.values()][0]).toEqual({
      uid: 'user/with/slashes',
      customerId: 'cus_test_1',
      recordedAt: 1_234,
    });
  });

  it('refuses a user id that is empty or too long, a customer id that is not a customer id, a bad collection and a bad database', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreCustomerStore(db);
    for (const uid of ['', 'x'.repeat(129)]) {
      await expect(store.get(uid)).rejects.toThrow(TypeError);
      await expect(store.putIfAbsent(uid, 'cus_test_1')).rejects.toThrow(TypeError);
    }
    for (const id of ['', 'price_test_1', 'cus_', 'cus_a/b', 'x'.repeat(300)])
      await expect(store.putIfAbsent('user_1', id)).rejects.toThrow(TypeError);
    expect(() => createFirestoreCustomerStore(db, { collection: '../x' })).toThrow(TypeError);
    expect(() => createFirestoreCustomerStore({} as never)).toThrow(TypeError);
    expect(db.docs.size).toBe(0);
  });

  it('lets a failing commit reach the caller and records nothing', async () => {
    const db = createFakePaymentDb();
    db.failNextCommit = new Error('store down');
    await expect(
      createFirestoreCustomerStore(db).putIfAbsent('user_1', 'cus_test_1'),
    ).rejects.toThrow('store down');
    expect(db.docs.size).toBe(0);
  });
});

describe('Checkout with the Firestore customer store', () => {
  const setup = () => {
    const db = createFakePaymentDb();
    const fake = createFakeStripe();
    const make = () =>
      createCheckoutSession({
        stripe: fake.client,
        store: createFirestoreCustomerStore(db),
        prices: { price_fakeOne1: 'payment' },
        successUrls: ['https://app.example.test/done'],
        cancelUrls: ['https://app.example.test/back'],
      });
    return { db, fake, make };
  };

  it('creates the customer once and reuses it for the same user, also after a restart', async () => {
    const t = setup();
    expect(await t.make()({ uid: 'uid-fake-001', priceId: 'price_fakeOne1' })).toMatchObject({
      ok: true,
    });
    expect(await t.make()({ uid: 'uid-fake-001', priceId: 'price_fakeOne1' })).toMatchObject({
      ok: true,
    }); // a second function instance: a restart
    expect(t.fake.customerCalls).toHaveLength(1);
    expect(t.fake.sessionCalls.map((c) => c.customer)).toEqual([
      t.fake.sessionCalls[0]?.customer,
      t.fake.sessionCalls[0]?.customer,
    ]);
  });

  it('gives each user their own customer', async () => {
    const t = setup();
    await t.make()({ uid: 'uid-a', priceId: 'price_fakeOne1' });
    await t.make()({ uid: 'uid-b', priceId: 'price_fakeOne1' });
    expect(t.fake.customerCalls).toHaveLength(2);
    expect(new Set(t.fake.sessionCalls.map((c) => c.customer)).size).toBe(2);
  });

  it('answers upstream_error, and creates no second customer, when the store is down for the first checkout and up for the second', async () => {
    const t = setup();
    t.db.failNextCommit = new Error('store down');
    expect(await t.make()({ uid: 'uid-fake-001', priceId: 'price_fakeOne1' })).toEqual({
      ok: false,
      code: 'upstream_error',
    });
    expect(await t.make()({ uid: 'uid-fake-001', priceId: 'price_fakeOne1' })).toMatchObject({
      ok: true,
    });
    expect(new Set(t.fake.sessionCalls.map((c) => c.customer)).size).toBe(1);
  });
});
