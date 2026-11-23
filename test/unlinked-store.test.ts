import { describe, expect, it } from 'vitest';
import { createFirestoreUnlinkedStore } from '../src/subscriptions/unlinked-firestore-store.js';
import { createMemoryUnlinkedStore } from '../src/subscriptions/unlinked-memory-store.js';
import type { UnlinkedStore, UnlinkedSubscription } from '../src/subscriptions/unlinked-types.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';

const record = (over: Partial<UnlinkedSubscription> = {}): UnlinkedSubscription => ({
  id: 'sub_test_1',
  customerId: 'cus_test_1',
  status: 'active',
  priceIds: ['price_test_1'],
  observedAtMs: 1_000,
  ...over,
});

const kinds: [string, () => UnlinkedStore][] = [
  ['memory', () => createMemoryUnlinkedStore()],
  ['Firestore (fake)', () => createFirestoreUnlinkedStore(createFakePaymentDb())],
];

describe.each(kinds)('the %s unlinked store', (_name, make) => {
  it('keeps a record and lists it by customer and in all', async () => {
    const store = make();
    expect(await store.put(record())).toBe('written');
    await store.put(record({ id: 'sub_test_2', customerId: 'cus_test_2' }));
    expect((await store.listForCustomer('cus_test_1', 10)).records).toEqual([record()]);
    expect((await store.list(10)).records.map((r) => r.id).sort()).toEqual([
      'sub_test_1',
      'sub_test_2',
    ]);
    expect(await store.listForCustomer('cus_test_9', 10)).toEqual({
      records: [],
      truncated: false,
    });
  });

  it('keeps the newer state: an older put changes nothing, a newer one replaces', async () => {
    const store = make();
    await store.put(record({ status: 'active', observedAtMs: 2_000 }));
    expect(await store.put(record({ status: 'incomplete', observedAtMs: 1_000 }))).toBe(
      'skipped_older',
    );
    expect((await store.list(5)).records[0]?.status).toBe('active');
    expect(await store.put(record({ status: 'canceled', observedAtMs: 3_000 }))).toBe('written');
    expect((await store.list(5)).records[0]?.status).toBe('canceled');
  });

  it('keeps to the limit and says when there are more', async () => {
    const store = make();
    for (const id of ['sub_test_1', 'sub_test_2', 'sub_test_3']) await store.put(record({ id }));
    expect(await store.list(3)).toMatchObject({ truncated: false });
    const cut = await store.list(2);
    expect([cut.records.length, cut.truncated]).toEqual([2, true]);
    const cutCustomer = await store.listForCustomer('cus_test_1', 2);
    expect([cutCustomer.records.length, cutCustomer.truncated]).toEqual([2, true]);
  });

  it('removes a record once and answers false for a repeat', async () => {
    const store = make();
    await store.put(record());
    expect(await store.remove('sub_test_1')).toBe(true);
    expect(await store.remove('sub_test_1')).toBe(false);
    expect((await store.list(5)).records).toEqual([]);
  });
});

describe('createFirestoreUnlinkedStore', () => {
  it('writes one document with the customer id, status, price ids, time and an expiry date, and nothing else', async () => {
    const db = createFakePaymentDb();
    await createFirestoreUnlinkedStore(db, { ttlDays: 10 }).put(record());
    expect(db.docs.get('stripeUnlinkedSubscriptions/sub_test_1')).toEqual({
      customerId: 'cus_test_1',
      status: 'active',
      priceIds: ['price_test_1'],
      observedAtMs: 1_000,
      expiresAt: new Date(1_000 + 10 * 86_400_000),
    });
  });

  it('refuses bad ids, a bad limit, a bad collection, a bad ttl and a bad database', async () => {
    const store = createFirestoreUnlinkedStore(createFakePaymentDb());
    await expect(store.put(record({ id: 'nope' }))).rejects.toThrow(TypeError);
    await expect(store.put(record({ customerId: 'nope' }))).rejects.toThrow(TypeError);
    await expect(store.listForCustomer('nope', 5)).rejects.toThrow(TypeError);
    await expect(store.list(0)).rejects.toThrow(TypeError);
    await expect(store.remove('nope')).rejects.toThrow(TypeError);
    const db = createFakePaymentDb();
    expect(() => createFirestoreUnlinkedStore(db, { collection: '1/x' })).toThrow(TypeError);
    for (const ttlDays of [0, 1.5, 4000]) {
      expect(() => createFirestoreUnlinkedStore(db, { ttlDays })).toThrow(TypeError);
    }
    expect(() => createFirestoreUnlinkedStore({} as never)).toThrow(TypeError);
  });

  it('refuses an id or collection with anything around a valid one, so no path can be built from it', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreUnlinkedStore(db);
    for (const id of ['sub_test_1/other', 'x/sub_test_1', 'sub_test_1 ', 'sub_']) {
      await expect(store.put(record({ id })), id).rejects.toThrow('not a subscription id');
      await expect(store.remove(id), id).rejects.toThrow('not a subscription id');
    }
    for (const customerId of ['cus_test_1/x', 'x/cus_test_1', 'cus_test_1 ']) {
      await expect(store.put(record({ customerId })), customerId).rejects.toThrow(
        'not a customer id',
      );
      await expect(store.listForCustomer(customerId, 5), customerId).rejects.toThrow(
        'not a customer id',
      );
    }
    for (const collection of ['good/../x', 'good x', 'good\n']) {
      expect(() => createFirestoreUnlinkedStore(db, { collection }), collection).toThrow(TypeError);
    }
    expect(db.docs.size).toBe(0);
  });

  it('accepts a ttl of 1 day and of 3650 days, the two ends of the allowed range', () => {
    const db = createFakePaymentDb();
    expect(() => createFirestoreUnlinkedStore(db, { ttlDays: 1 })).not.toThrow();
    expect(() => createFirestoreUnlinkedStore(db, { ttlDays: 3650 })).not.toThrow();
    expect(() => createFirestoreUnlinkedStore(db, { ttlDays: 3651 })).toThrow(TypeError);
  });

  it('skips a document that does not have the kept fields', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreUnlinkedStore(db);
    await store.put(record());
    db.docs.set('stripeUnlinkedSubscriptions/sub_test_bad', { customerId: 'cus_test_1' });
    expect((await store.list(5)).records.map((r) => r.id)).toEqual(['sub_test_1']);
  });
});
