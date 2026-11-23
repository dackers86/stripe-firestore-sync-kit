import { initializeApp, deleteApp, type App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFirestoreCustomerStore } from '../../src/checkout/firestore-customer-store.js';
import { fixtureCustomerCollection, runTag, waitFor } from './support.js';

const emulators = process.env['FIREBASE_AUTH_EMULATOR_HOST'] !== undefined;

// The Auth and Cloud Functions emulators run next to Firestore (npm run test:integration starts all three). The functions codebase in
// test/functions-fixture wires the kit's user-deleted handler to the Auth trigger as an installer would; this test deletes a real emulated Auth user
// and checks what the trigger did in Firestore. No Stripe call is made and no real Firebase project is used.
describe.skipIf(!emulators)(
  'Auth and Functions emulators: a deleted user loses only the customer mapping',
  () => {
    const tag = runTag();
    let app: App;

    beforeAll(() => {
      process.env['METADATA_SERVER_DETECTION'] = 'none';
      app = initializeApp({ projectId: 'demo-stripe-kit-integration' }, `auth-functions-${tag}`);
    });

    afterAll(async () => {
      await deleteApp(app);
    });

    /**
     * The Functions emulator opens its port before it has registered the trigger, and an Auth event sent earlier is lost. A throwaway user is created,
     * given a mapping and deleted, until the trigger has answered once (the mapping is gone). Bounded: 12 tries of at most 8 seconds each; every probe user
     * is deleted by the trigger or, when it never answers, the test fails with a plain message.
     */
    async function waitForTrigger(): Promise<void> {
      const auth = getAuth(app);
      const store = createFirestoreCustomerStore(getFirestore(app), {
        collection: fixtureCustomerCollection(),
      });
      for (let attempt = 0; attempt < 12; attempt += 1) {
        const uid = `probe_${tag}_${String(attempt)}`;
        await auth.createUser({ uid });
        await store.putIfAbsent(uid, 'cus_test_probe');
        await auth.deleteUser(uid);
        const gone = await waitFor(
          async () => ((await store.get(uid)) === undefined ? true : undefined),
          'the probe mapping to be removed',
          8_000,
        ).catch(() => false);
        if (gone) return;
      }
      throw new Error('the user-deleted trigger never answered');
    }

    it("removes the deleted user's mapping, keeps another user's mapping and the payment records", async () => {
      await waitForTrigger();
      const auth = getAuth(app);
      const db = getFirestore(app);
      const store = createFirestoreCustomerStore(db, { collection: fixtureCustomerCollection() });
      const gone = await auth.createUser({ uid: `gone_${tag}` });
      const stays = await auth.createUser({ uid: `stays_${tag}` });
      expect(await store.putIfAbsent(gone.uid, 'cus_test_gone')).toBe('cus_test_gone');
      expect(await store.putIfAbsent(stays.uid, 'cus_test_stays')).toBe('cus_test_stays');
      await db
        .collection('stripePayments')
        .doc(`pi_${tag}`)
        .set({ firebaseUid: gone.uid, status: 'succeeded', amount: 1900 });

      await auth.deleteUser(gone.uid);

      // The trigger runs in the Functions emulator, so the mapping disappears a moment after the user does.
      await waitFor(
        async () => ((await store.get(gone.uid)) === undefined ? true : undefined),
        'the mapping of the deleted user to be removed',
        60_000,
      );
      expect(await store.get(stays.uid), "another user's mapping is untouched").toBe(
        'cus_test_stays',
      );
      const payment = (await db.collection('stripePayments').doc(`pi_${tag}`).get()).data();
      expect(payment, 'the payment record stays').toMatchObject({
        status: 'succeeded',
        amount: 1900,
      });
      await auth.deleteUser(stays.uid);
    }, 120_000);
  },
);
