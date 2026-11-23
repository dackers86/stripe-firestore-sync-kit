// Hidden test: copied into the working copy as test/hidden-<id>.test.mjs only when the run is graded, so an agent never sees it.
import { describe, expect, it } from 'vitest';
import { createFirestoreUnlinkedStore } from '../src/subscriptions/unlinked-firestore-store.ts';
import { createFakePaymentDb } from './support/fake-payment-db.ts';

describe('the time to live of the unlinked subscription store', () => {
  it('accepts 3650 days and refuses 3651', () => {
    const db = createFakePaymentDb();
    expect(() => createFirestoreUnlinkedStore(db, { ttlDays: 3650 })).not.toThrow();
    expect(() => createFirestoreUnlinkedStore(db, { ttlDays: 3651 })).toThrow('ttlDays');
  });
});
