import { describe, expect, it } from 'vitest';
import { createFakePaymentDb } from './support/fake-payment-db.js';

describe('the fake payment database', () => {
  it('replaces the whole document on set unless a merge is asked for, as Firestore does', async () => {
    const db = createFakePaymentDb();
    const ref = db.collection('c').doc('d');
    await db.runTransaction((t) => Promise.resolve(t.set(ref, { a: 1, b: 2 })));
    await db.runTransaction((t) => Promise.resolve(t.set(ref, { a: 9 })));
    expect(db.docs.get('c/d')).toEqual({ a: 9 });
    await db.runTransaction((t) => Promise.resolve(t.set(ref, { c: 3 }, { merge: true })));
    expect(db.docs.get('c/d')).toEqual({ a: 9, c: 3 });
    await db.runTransaction((t) => Promise.resolve(t.set(ref, { a: 5 }, { merge: false })));
    expect(db.docs.get('c/d')).toEqual({ a: 5 });
  });
});
