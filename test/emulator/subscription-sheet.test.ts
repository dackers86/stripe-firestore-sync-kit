import { describe, expect, it } from 'vitest';
import { createFirestoreCustomerStore } from '../../src/checkout/firestore-customer-store.js';
import { createFirestoreTrialStore } from '../../src/checkout/firestore-trial-store.js';
import { createSubscriptionSheet } from '../../src/payment-sheet/create-subscription-sheet.js';
import { createFakeSubscriptionSheetStripe } from '../support/fake-subscription-sheet-stripe.js';
import { emulatorDb, uniqueCollection } from './support.js';

const PRICE = 'price_recurring1';

/** One instance of the function on the real Firestore stores of one test (its own collections), with the fake Stripe of that test. */
function build(
  db: ReturnType<typeof emulatorDb>,
  names: { customers: string; trials: string },
  fake = createFakeSubscriptionSheetStripe(),
) {
  const sheet = createSubscriptionSheet({
    stripe: fake.client,
    store: createFirestoreCustomerStore(db, { collection: names.customers }),
    prices: { [PRICE]: 'subscription' },
    trialDays: { [PRICE]: 14 },
    trials: createFirestoreTrialStore(db, { collection: names.trials }),
    now: () => Date.parse('2026-11-23T10:00:00Z'),
  });
  return { sheet, fake };
}

describe('the subscription sheet on the Firestore emulator', () => {
  it('records the customer mapping in Firestore and reuses it from a second instance of the function', async () => {
    const db = emulatorDb();
    const names = { customers: uniqueCollection('customers'), trials: uniqueCollection('trials') };
    const fake = createFakeSubscriptionSheetStripe();
    const first = await build(db, names, fake).sheet({ uid: 'user_1', priceId: PRICE });
    expect(first).toMatchObject({ ok: true, customerId: 'cus_fake1' });
    const stored = await db.collection(names.customers).get();
    expect(stored.size).toBe(1);
    expect(stored.docs[0]?.data()).toMatchObject({ customerId: 'cus_fake1' });
    // A restarted function (a new instance, the same database) finds the customer and the incomplete subscription instead of making new ones.
    const second = await build(db, names, fake).sheet({ uid: 'user_1', priceId: PRICE });
    expect(second).toEqual(first);
    expect(fake.customerCalls).toHaveLength(1);
    expect(fake.createCalls).toHaveLength(1);
  });

  it('records the trial once in Firestore: a second subscription after the first is gone has none, also from a new instance', async () => {
    const db = emulatorDb();
    const names = { customers: uniqueCollection('customers'), trials: uniqueCollection('trials') };
    const fake = createFakeSubscriptionSheetStripe();
    const one = await build(db, names, fake).sheet({ uid: 'user_1', priceId: PRICE });
    expect(one).toMatchObject({ ok: true, intentType: 'setup' });
    expect((await db.collection(names.trials).get()).size).toBe(1);
    fake.setStatus('sub_fake1', 'canceled');
    // the clock of the function is fixed, so the idempotency key repeats: a new key needs a later window
    const later = createSubscriptionSheet({
      stripe: fake.client,
      store: createFirestoreCustomerStore(db, { collection: names.customers }),
      prices: { [PRICE]: 'subscription' },
      trialDays: { [PRICE]: 14 },
      trials: createFirestoreTrialStore(db, { collection: names.trials }),
      now: () => Date.parse('2026-11-23T12:00:00Z'),
    });
    expect(await later({ uid: 'user_1', priceId: PRICE })).toMatchObject({
      ok: true,
      intentType: 'payment',
    });
    expect(fake.createCalls.map((c) => c.params.trial_period_days)).toEqual([14, undefined]);
    expect((await db.collection(names.trials).get()).size).toBe(1);
  });

  it('gives only one of several calls that run at the same time a trial, and one subscription', async () => {
    const db = emulatorDb();
    const names = { customers: uniqueCollection('customers'), trials: uniqueCollection('trials') };
    const fake = createFakeSubscriptionSheetStripe();
    const answers = await Promise.all(
      Array.from({ length: 4 }, () =>
        build(db, names, fake).sheet({ uid: 'user_1', priceId: PRICE }),
      ),
    );
    expect(answers.every((a) => a.ok)).toBe(true);
    expect(
      fake.createCalls.filter((c) => c.params.trial_period_days === 14).length,
    ).toBeLessThanOrEqual(1);
    expect(new Set(fake.createCalls.map((c) => c.idempotencyKey)).size).toBe(1); // one idempotency key: Stripe makes one subscription
    expect((await db.collection(names.trials).get()).size).toBe(1);
  });

  it('grants nothing itself: no subscription, entitlement or claim document is written', async () => {
    const db = emulatorDb();
    const names = { customers: uniqueCollection('customers'), trials: uniqueCollection('trials') };
    const uid = `user_${uniqueCollection('u')}`;
    await build(db, names).sheet({ uid, priceId: PRICE });
    expect((await db.collection('stripeEntitlements').doc(uid).get()).exists).toBe(false);
    expect((await db.collection('stripeSubscriptions').where('uid', '==', uid).get()).size).toBe(0);
  });
});
