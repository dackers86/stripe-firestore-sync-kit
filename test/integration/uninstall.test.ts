import Stripe from 'stripe';
import { initializeApp, deleteApp, type App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STRIPE_API_VERSION } from '../../src/checkout/stripe-client.js';
import { createSubscriptionClaims } from '../../src/claims/subscription-claims.js';
import { createFirestoreSubscriptionStore } from '../../src/subscriptions/firestore-store.js';
import { uniqueCollection } from '../emulator/support.js';
import { TAG_KEY, createCleanup, integrationKey, runTag } from './support.js';
import { owned } from './own.js';
import { upsert } from '../support/upsert.js';

const key = integrationKey();
const emulators = process.env['FIREBASE_AUTH_EMULATOR_HOST'] !== undefined;

// The steps of okf/playbooks/uninstall-and-clean-up.md that can run without a real Firebase project: the Stripe webhook endpoint is deleted through the
// API (and nothing else at Stripe goes with it), and the subscription custom claim is taken off users while their other claims and the stored data stay
// until deleted by hand. Function secrets, the time-to-live policy and the security rules need a real project and are not covered here.
describe.skipIf(key === undefined)('uninstall: Stripe webhook endpoint (test API)', () => {
  const cleanup = createCleanup();
  const tag = runTag();
  let stripe: Stripe;

  beforeAll(() => {
    stripe = new Stripe(key ?? '', { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 3 });
  });

  afterAll(async () => {
    await cleanup.run();
  });

  it('deletes the endpoint with DELETE /v1/webhook_endpoints/{id} and leaves a customer at Stripe alone', async () => {
    const customer = await stripe.customers.create({ metadata: { [TAG_KEY]: tag } });
    cleanup.add('delete customer', async () => {
      const now = await stripe.customers.retrieve(customer.id);
      if (!('deleted' in now))
        await stripe.customers.del(await owned(stripe.customers, customer.id));
    });
    const endpoint = await stripe.webhookEndpoints.create({
      url: `https://uninstall-${tag}.invalid/stripe-webhook`,
      enabled_events: ['payment_intent.succeeded'],
      metadata: { [TAG_KEY]: tag },
    });
    cleanup.add('delete webhook endpoint', async () => {
      try {
        await stripe.webhookEndpoints.del(await owned(stripe.webhookEndpoints, endpoint.id));
      } catch (error) {
        if ((error as { code?: unknown }).code !== 'resource_missing') throw error;
      }
    });
    const listed = async (): Promise<boolean> =>
      (await stripe.webhookEndpoints.list({ limit: 100 })).data.some((e) => e.id === endpoint.id);
    expect(await listed(), 'the endpoint exists before the uninstall').toBe(true);

    const result = await stripe.webhookEndpoints.del(
      await owned(stripe.webhookEndpoints, endpoint.id),
    );
    expect(result).toMatchObject({ id: endpoint.id, deleted: true });

    expect(await listed(), 'the endpoint is gone from the account').toBe(false);
    await expect(stripe.webhookEndpoints.retrieve(endpoint.id)).rejects.toMatchObject({
      code: 'resource_missing',
    });
    const kept = await stripe.customers.retrieve(customer.id);
    expect('deleted' in kept, 'the customer stays at Stripe until deleted there').toBe(false);
  }, 60_000);
});

describe.skipIf(!emulators)(
  'uninstall: claims and stored data (Auth and Firestore emulators)',
  () => {
    const tag = runTag();
    let app: App;

    beforeAll(() => {
      process.env['METADATA_SERVER_DETECTION'] = 'none';
      app = initializeApp({ projectId: 'demo-stripe-kit-integration' }, `uninstall-${tag}`);
    });

    afterAll(async () => {
      await deleteApp(app);
    });

    /** The playbook's step for the claim: remove the one key the hook owns, keep every other claim, and clear all claims only when nothing else is left. */
    async function removeClaim(uid: string, claimName: string): Promise<void> {
      const auth = getAuth(app);
      const claims = (await auth.getUser(uid)).customClaims ?? {};
      const rest = Object.fromEntries(
        Object.entries(claims).filter(([name]) => name !== claimName),
      );
      await auth.setCustomUserClaims(uid, Object.keys(rest).length === 0 ? null : rest);
    }

    it('takes the subscription claim off a user, keeps the other claims, and keeps the stored data until it is deleted by hand', async () => {
      const auth = getAuth(app);
      const db = getFirestore(app);
      const subsName = uniqueCollection('subscriptions');
      const paymentsName = uniqueCollection('payments');
      const subscriptions = createFirestoreSubscriptionStore(db, { collection: subsName });
      const sync = createSubscriptionClaims({ auth, subscriptions });

      const withOther = await auth.createUser({ uid: `claims_${tag}` });
      const onlyKit = await auth.createUser({ uid: `kitonly_${tag}` });
      await auth.setCustomUserClaims(withOther.uid, { role: 'editor' });
      const sub = (uid: string, id: string) => ({
        id,
        customerId: `cus_test_${tag}`,
        uid,
        status: 'active',
        priceIds: ['price_test_x'],
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false,
        livemode: false,
      });
      for (const [user, id] of [
        [withOther.uid, `sub_${tag}_a`],
        [onlyKit.uid, `sub_${tag}_b`],
      ] as const) {
        await upsert(subscriptions, sub(user, id), Date.now());
        await sync(sub(user, id));
      }
      expect((await auth.getUser(withOther.uid)).customClaims).toEqual({
        role: 'editor',
        subscription: true,
      });
      expect((await auth.getUser(onlyKit.uid)).customClaims).toEqual({ subscription: true });

      // Uninstall: the claim goes, the rest of the user's claims do not.
      await removeClaim(withOther.uid, 'subscription');
      await removeClaim(onlyKit.uid, 'subscription');
      expect((await auth.getUser(withOther.uid)).customClaims).toEqual({ role: 'editor' });
      expect((await auth.getUser(onlyKit.uid)).customClaims ?? {}).toEqual({});

      // Removing the package or the claim deletes no data: the subscription documents are still there, and so is a document of the kit's other collections.
      await db.collection(paymentsName).doc(`pi_${tag}`).set({ status: 'succeeded' });
      for (const id of [`sub_${tag}_a`, `sub_${tag}_b`]) {
        expect((await db.collection(subsName).doc(id).get()).exists).toBe(true);
      }
      expect((await db.collection(paymentsName).doc(`pi_${tag}`).get()).exists).toBe(true);

      // The documented hand deletion of a collection removes its documents, and only those of the collection that was named.
      await db.recursiveDelete(db.collection(subsName));
      for (const id of [`sub_${tag}_a`, `sub_${tag}_b`]) {
        expect((await db.collection(subsName).doc(id).get()).exists).toBe(false);
      }
      expect((await db.collection(paymentsName).doc(`pi_${tag}`).get()).exists).toBe(true);

      await db.collection(paymentsName).doc(`pi_${tag}`).delete();
      await auth.deleteUsers([withOther.uid, onlyKit.uid]);
    }, 60_000);
  },
);
