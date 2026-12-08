import { describe, expect, it } from 'vitest';
import { createFirestoreCustomerStore } from '../src/checkout/firestore-customer-store.js';
import { createFirestoreTrialStore } from '../src/checkout/firestore-trial-store.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createMemoryTrialStore } from '../src/checkout/memory-trial-store.js';
import { createFirestoreEntitlementStore } from '../src/entitlements/firestore-entitlement-store.js';
import { createFirestorePaymentStore } from '../src/payments/firestore-payment-store.js';
import { createFirestoreSubscriptionStore } from '../src/subscriptions/firestore-store.js';
import { createMemorySubscriptionStore } from '../src/subscriptions/memory-store.js';
import { createFakeFirestore } from './support/fake-firestore.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';
import { GOOD } from './support/user-ids.js';
import { apply, upsert } from './support/upsert.js';

const snapshot = (uid: string) => ({
  id: 'sub_test_1',
  customerId: 'cus_test_1',
  uid,
  status: 'active',
  priceIds: ['price_test_1'],
  currentPeriodEnd: 1_800_000_000,
  cancelAtPeriodEnd: false,
  created: 1_700_000_000,
  livemode: false,
});

describe('every store takes every user id that the rule accepts', () => {
  it('keeps the customer of a user under an id such as auth0|123, in memory and in Firestore', async () => {
    for (const store of [
      createMemoryCustomerStore(),
      createFirestoreCustomerStore(createFakePaymentDb()),
    ]) {
      for (const uid of GOOD) {
        expect(await store.putIfAbsent(uid, 'cus_test_1'), JSON.stringify(uid)).toBe('cus_test_1');
        expect(await store.get(uid), JSON.stringify(uid)).toBe('cus_test_1');
      }
    }
  });

  it('claims a trial once per user and price under any such id, in memory and in Firestore', async () => {
    for (const store of [
      createMemoryTrialStore(),
      createFirestoreTrialStore(createFakePaymentDb()),
    ]) {
      for (const uid of GOOD) {
        expect(await store.claim(uid, 'price_test_1', 'claim_test'), JSON.stringify(uid)).toBe(
          true,
        );
        expect(await store.claim(uid, 'price_test_1', 'claim_test'), JSON.stringify(uid)).toBe(
          false,
        );
      }
    }
  });

  it('stores an entitlement under a document named by the id, and a payment and a subscription with the id in a field', async () => {
    const entitlements = createFirestoreEntitlementStore(createFakePaymentDb());
    const payments = createFirestorePaymentStore(createFakePaymentDb());
    const memory = createMemorySubscriptionStore();
    const firestore = createFirestoreSubscriptionStore(createFakeFirestore());
    for (const uid of GOOD) {
      expect(
        await entitlements.apply(
          uid,
          {
            customerId: 'cus_test_1',
            features: [],
            truncated: false,
            observedAt: 1,
          },
          await entitlements.revision(uid),
        ),
        JSON.stringify(uid),
      ).toBe('written');
      await expect(
        apply(payments, 'pi_test_1', {
          status: 'succeeded',
          amount: 100,
          currency: 'gbp',
          firebaseUid: uid,
          created: 1,
          observedAt: 1,
          failureCode: null,
        }),
      ).resolves.toBeDefined();
      expect(await upsert(memory, snapshot(uid), 1), JSON.stringify(uid)).toBe('written');
      expect(await upsert(firestore, snapshot(uid), 1), JSON.stringify(uid)).toBe('written');
      expect((await firestore.listForUser(uid, 5)).subscriptions, JSON.stringify(uid)).toHaveLength(
        1,
      );
    }
  });
});
