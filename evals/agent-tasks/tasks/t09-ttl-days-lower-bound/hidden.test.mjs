// Hidden test: copied into the working copy as test/hidden-<id>.test.mjs only when the run is graded, so an agent never sees it.
import { describe, expect, it } from 'vitest';
import { createFirestoreUnlinkedStore } from '../src/subscriptions/unlinked-firestore-store.ts';
import { createFakePaymentDb } from './support/fake-payment-db.ts';

describe('the time to live of the unlinked subscription store', () => {
  it('accepts 1 day and refuses 0 and a fraction', () => {
    const db = createFakePaymentDb();
    expect(() => createFirestoreUnlinkedStore(db, { ttlDays: 1 })).not.toThrow();
    for (const ttlDays of [0, 0.5]) {
      expect(() => createFirestoreUnlinkedStore(db, { ttlDays })).toThrow('ttlDays');
    }
  });
});
