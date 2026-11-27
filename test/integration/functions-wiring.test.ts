import { createHash } from 'node:crypto';
import { initializeApp, deleteApp, type App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFirestoreCustomerStore } from '../../src/checkout/firestore-customer-store.js';
import { STRIPE_API_VERSION } from '../../src/checkout/stripe-client.js';
import { header } from '../support/sign.js';
import {
  fixtureCustomerCollection,
  fixtureWebhookEvents,
  fixtureWebhookPayments,
  runTag,
  waitFor,
} from './support.js';

const emulators = process.env['FIREBASE_AUTH_EMULATOR_HOST'] !== undefined;
const PROJECT = 'demo-stripe-kit-integration';
const FUNCTIONS = process.env['KIT_IT_FUNCTIONS_URL'] ?? 'http://127.0.0.1:5199';
const WEBHOOK_URL = `${FUNCTIONS}/${PROJECT}/us-central1/stripeWebhook`;
// The same derivation as test/functions-fixture/index.cjs: a fixed fake secret for the emulator, never a Stripe value.
const SECRET = `whsec_${createHash('sha256').update('kit-functions-fixture').digest('hex').slice(0, 32)}`;

// Two more pieces of the functions fixture, deployed to the Functions emulator the way an installer wires the kit: the Auth user-created trigger (with a fake
// Stripe in the fixture's process) and the webhook function (the kit's handler, a fake Stripe source and the real Firestore stores). No Stripe call is made and
// no real Firebase project is used.
describe.skipIf(!emulators)(
  'Functions emulator: the user-created trigger and the webhook function',
  () => {
    const tag = runTag();
    const id = tag.replace(/[^A-Za-z0-9]/g, '_');
    let app: App;
    const users: string[] = [];

    beforeAll(() => {
      process.env['METADATA_SERVER_DETECTION'] = 'none';
      app = initializeApp({ projectId: PROJECT }, `functions-wiring-${tag}`);
    });

    afterAll(async () => {
      const db = getFirestore(app);
      const auth = getAuth(app);
      await auth.deleteUsers(users).catch(() => undefined); // the user-deleted trigger removes their mappings too
      await db.collection(fixtureWebhookEvents()).doc(`evt_${id}`).delete();
      await db.collection(fixtureWebhookPayments()).doc(`pi_${id}`).delete();
      await deleteApp(app);
    });

    /** A body in Stripe's event shape for a succeeded payment, with ids of this run. */
    const body = (): string =>
      JSON.stringify({
        id: `evt_${id}`,
        object: 'event',
        api_version: STRIPE_API_VERSION,
        created: 1_798_790_101,
        livemode: false,
        type: 'payment_intent.succeeded',
        data: { object: { id: `pi_${id}`, object: 'payment_intent', livemode: false } },
      });
    const post = async (
      raw: string,
      signature: string,
    ): Promise<{ status: number; json: unknown }> => {
      const response = await fetch(WEBHOOK_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'stripe-signature': signature },
        body: raw,
      });
      return { status: response.status, json: await response.json().catch(() => undefined) };
    };

    it('a created user gets a customer mapping from the trigger, and only once', async () => {
      const auth = getAuth(app);
      const store = createFirestoreCustomerStore(getFirestore(app), {
        collection: fixtureCustomerCollection(),
      });
      // The emulator opens its port before it has registered the trigger, and an Auth event sent earlier is lost: create probe users until one is answered.
      let probed = false;
      for (let attempt = 0; attempt < 12 && !probed; attempt += 1) {
        const uid = `probe_c_${id}_${String(attempt)}`;
        users.push(uid);
        await auth.createUser({ uid });
        probed = await waitFor(
          async () => ((await store.get(uid)) === undefined ? undefined : true),
          'the probe mapping to appear',
          8_000,
        ).catch(() => false);
      }
      if (!probed) throw new Error('the user-created trigger never answered');

      const uid = `created_${id}`;
      users.push(uid);
      await auth.createUser({ uid });
      const mapped = await waitFor(
        async () => await store.get(uid),
        'the new user mapping to appear',
        60_000,
      );
      expect(mapped, 'the fake Stripe made the customer').toBe(`cus_fixture_${uid}`);
      expect(await store.get(`stays_unset_${id}`), 'a user that was not created has none').toBe(
        undefined,
      );
      expect(await store.putIfAbsent(uid, 'cus_fixture_other'), 'the first mapping wins').toBe(
        mapped,
      );
    }, 180_000);

    it('answers a bad signature and a signed body that is not an event with fixed codes and records neither', async () => {
      const db = getFirestore(app);
      const recorded = async (): Promise<number> =>
        (await db.collection(fixtureWebhookEvents()).get()).size;
      const before = await recorded();
      const bad = await waitFor(
        async () => {
          const answer = await post(body(), 't=1,v1=00');
          return answer.status === 400 ? answer : undefined;
        },
        'the webhook function to answer',
        60_000,
      );
      expect(bad.json).toEqual({ error: 'no_match' });
      // Signed bodies that are JSON but no event. A body that is not JSON at all is refused before the kit's handler runs.
      for (const [raw, error] of [
        ['[]', 'invalid_body'],
        [`{"id":"evt_${id}"}`, 'invalid_event'],
      ] as const) {
        const answer = await post(raw, header(SECRET, Math.floor(Date.now() / 1000), raw));
        expect(answer).toEqual({ status: 400, json: { error } });
      }
      expect(await recorded()).toBe(before);
    }, 180_000);

    it('the same signed body posted twice is recorded once and the payment is written once', async () => {
      const db = getFirestore(app);
      const raw = body();
      const now = Math.floor(Date.now() / 1000);
      // The emulator can answer 404 for the function before it is registered, so a bad signature is sent until the function answers 400.
      await waitFor(
        async () => ((await post(raw, 't=1,v1=00')).status === 400 ? true : undefined),
        'the webhook function to answer',
        60_000,
      );
      expect((await db.collection(fixtureWebhookEvents()).doc(`evt_${id}`).get()).exists).toBe(
        false,
      );

      const signature = header(SECRET, now, raw);
      const first = await post(raw, signature);
      expect(first).toEqual({ status: 200, json: { received: true, outcome: 'applied' } });
      const event = (await db.collection(fixtureWebhookEvents()).doc(`evt_${id}`).get()).data();
      expect(event).toMatchObject({ type: 'payment_intent.succeeded', outcome: 'applied' });
      const payment = (await db.collection(fixtureWebhookPayments()).doc(`pi_${id}`).get()).data();
      expect(payment).toMatchObject({ status: 'succeeded', amount: 1900, currency: 'gbp' });

      // Change the stored payment, then deliver the same body again: a recorded event is answered as a duplicate and its work is not run again.
      await db.collection(fixtureWebhookPayments()).doc(`pi_${id}`).update({ amount: 1 });
      const second = await post(raw, header(SECRET, now + 1, raw));
      expect(second).toEqual({ status: 200, json: { received: true, duplicate: true } });
      expect(
        (await db.collection(fixtureWebhookPayments()).doc(`pi_${id}`).get()).data(),
        'the duplicate did not run the handler again',
      ).toMatchObject({ amount: 1 });
      const records = await db
        .collection(fixtureWebhookEvents())
        .where('type', '==', 'payment_intent.succeeded')
        .get();
      expect(records.docs.filter((d) => d.id === `evt_${id}`)).toHaveLength(1);
    }, 180_000);
  },
);
