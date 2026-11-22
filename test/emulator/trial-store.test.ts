import { describe, expect, it } from 'vitest';
import { createCheckoutSession } from '../../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../../src/checkout/memory-store.js';
import { createFirestoreTrialStore } from '../../src/checkout/firestore-trial-store.js';
import { createFakeStripe } from '../support/fake-stripe.js';
import { emulatorDb, uniqueCollection } from './support.js';

const SUB = 'price_fakeSubscription1';
const SUB2 = 'price_fakeSubscription2';

describe('the Firestore trial store on the emulator', () => {
  it('records the first claim per user and price, refuses the second also from a second store instance, and keeps users and prices apart', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('trials');
    expect(await createFirestoreTrialStore(db, { collection }).claim('user_1', SUB)).toBe(true);
    const restarted = createFirestoreTrialStore(db, { collection });
    expect(await restarted.claim('user_1', SUB)).toBe(false);
    expect(await restarted.claim('user_1', SUB2)).toBe(true);
    expect(await restarted.claim('user_2', SUB)).toBe(true);
    expect((await db.collection(collection).get()).size).toBe(3);
  });

  it('lets exactly one of several claims that run at the same time win, in every round', async () => {
    const db = emulatorDb();
    // Five rounds, each on its own collection with four concurrent claims for one user and price. The rounds run side by side, and the timeout
    // leaves room for the emulator's retries of colliding transactions when the machine is busy.
    await Promise.all(
      Array.from({ length: 5 }, async (_unused, round) => {
        const collection = uniqueCollection('trials');
        const store = createFirestoreTrialStore(db, { collection });
        const answers = await Promise.all([
          store.claim('user_1', SUB),
          store.claim('user_1', SUB),
          createFirestoreTrialStore(db, { collection }).claim('user_1', SUB),
          createFirestoreTrialStore(db, { collection }).claim('user_1', SUB),
        ]);
        expect(answers.filter(Boolean), `round ${String(round)}`).toHaveLength(1);
        expect((await db.collection(collection).get()).size).toBe(1);
      }),
    );
  }, 60_000);

  it('gives the claim back on release without deleting the document, and the next claim wins again once', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('trials');
    const store = createFirestoreTrialStore(db, { collection, now: () => 7 });
    await store.claim('user_1', SUB);
    await store.release('user_1', SUB);
    const docs = (await db.collection(collection).get()).docs;
    expect(docs).toHaveLength(1);
    expect(docs[0]?.data()).toEqual({ uid: 'user_1', priceId: SUB, claimed: false, claimedAt: 7 });
    const again = await Promise.all([store.claim('user_1', SUB), store.claim('user_1', SUB)]);
    expect(again.filter(Boolean)).toHaveLength(1);
  });

  it('gives the trial to one of two checkouts for one user from two function instances', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('trials');
    const fake = createFakeStripe();
    const make = () =>
      createCheckoutSession({
        stripe: fake.client,
        store: createMemoryCustomerStore(),
        trials: createFirestoreTrialStore(db, { collection }),
        prices: { [SUB]: 'subscription' },
        options: { [SUB]: { trialDays: 14 } },
        successUrls: ['https://app.example.test/done'],
        cancelUrls: ['https://app.example.test/back'],
      });
    await Promise.all([
      make()({ uid: 'uid-fake-001', priceId: SUB }),
      make()({ uid: 'uid-fake-001', priceId: SUB }),
    ]);
    const days = fake.sessionCalls.map((c) => c.subscription_data?.trial_period_days);
    expect(days.filter((d) => d === 14)).toHaveLength(1);
    expect(days.filter((d) => d === undefined)).toHaveLength(1);
  });
});
