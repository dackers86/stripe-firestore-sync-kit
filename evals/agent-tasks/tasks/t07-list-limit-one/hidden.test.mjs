// Hidden test: copied into the working copy as test/hidden-<id>.test.mjs only when the run is graded, so an agent never sees it.
import { describe, expect, it } from 'vitest';
import { createFirestoreSubscriptionStore } from '../src/subscriptions/firestore-store.ts';
import { createFakePaymentDb } from './support/fake-payment-db.ts';

describe('listing the subscriptions of a user', () => {
  it('accepts every whole number from 1 upwards as the limit, and refuses 0 and a fraction', async () => {
    const store = createFirestoreSubscriptionStore(createFakePaymentDb());
    for (const limit of [1, 2, 100]) {
      await expect(store.listForUser('uid-1', limit)).resolves.toBeDefined();
    }
    for (const limit of [0, -1, 1.5]) {
      await expect(store.listForUser('uid-1', limit)).rejects.toThrow('limit');
    }
  });
});
