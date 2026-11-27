import { initializeApp, deleteApp, type App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSubscriptionClaims } from '../../src/claims/subscription-claims.js';
import { createFirestoreSubscriptionStore } from '../../src/subscriptions/firestore-store.js';
import { createSubscriptionHandlers } from '../../src/subscriptions/sync.js';
import type { SubscriptionSnapshot } from '../../src/subscriptions/types.js';
import { createFirestoreEventStore } from '../../src/webhook/firestore-store.js';
import { createWebhookHandler } from '../../src/webhook/handler.js';
import { uniqueCollection } from '../emulator/support.js';
import { golden, signedRequest, withId, type GoldenEvent } from '../support/golden.js';
import { FAKE_SECRET } from '../support/sign.js';
import { runTag } from './support.js';

const emulators = process.env['FIREBASE_AUTH_EMULATOR_HOST'] !== undefined;
const NOW_MS = Date.parse('2026-11-19T12:00:00Z');
const NOW_S = Math.floor(NOW_MS / 1000);

// invoice.paid and invoice.payment_failed through the real webhook handler, the subscription sync and the claims hook, on the Firestore and Auth
// emulators: a signed delivery, the stored subscription and the custom claim of a real emulated Auth user. The only fake is Stripe's answer to the fetch.
// No Stripe call is made and no real Firebase project is used.
describe.skipIf(!emulators)('invoices through the webhook: subscription and claim', () => {
  const tag = runTag().replace(/[^A-Za-z0-9]/g, '_');
  const uid = `inv_claims_${tag}`;
  let app: App;

  beforeAll(async () => {
    process.env['METADATA_SERVER_DETECTION'] = 'none';
    app = initializeApp({ projectId: 'demo-stripe-kit-integration' }, `invoice-claims-${tag}`);
    await getAuth(app).createUser({ uid });
    await getAuth(app).setCustomUserClaims(uid, { role: 'editor' });
  });

  afterAll(async () => {
    await getAuth(app).deleteUser(uid);
    await deleteApp(app);
  });

  const snapshot = (status: string): SubscriptionSnapshot => ({
    id: 'sub_test_0001',
    customerId: 'cus_test_0001',
    uid,
    status,
    priceIds: ['price_test_0001'],
    currentPeriodEnd: 1_801_292_000,
    cancelAtPeriodEnd: false,
    livemode: false,
  });

  /** The whole path with the real parts; `state.status` is what Stripe answers when the kit fetches the subscription again. */
  function rig(status: string) {
    const state = { status, fetches: 0 };
    const db = getFirestore(app);
    const events = uniqueCollection('inv_claims_events');
    const subs = uniqueCollection('inv_claims_subs');
    const store = createFirestoreSubscriptionStore(db, { collection: subs });
    let tick = 1000;
    const handle = createWebhookHandler({
      endpointSecret: FAKE_SECRET,
      store: createFirestoreEventStore(db, { collection: events }),
      now: () => NOW_MS,
      handlers: createSubscriptionHandlers({
        erased: false,
        source: {
          retrieve: () => {
            state.fetches += 1;
            return Promise.resolve(snapshot(state.status));
          },
        },
        store,
        now: () => (tick += 1),
        afterWrite: createSubscriptionClaims({ auth: getAuth(app), subscriptions: store }),
      }),
    });
    return {
      state,
      deliver: (event: GoldenEvent) => handle(signedRequest(event, NOW_S)),
      stored: async () => (await db.collection(subs).doc('sub_test_0001').get()).data(),
      recorded: async () => (await db.collection(events).get()).size,
      claims: async () => (await getAuth(app).getUser(uid)).customClaims ?? {},
    };
  }

  it('invoice.paid stores an active subscription and sets the claim, and keeps the other claims', async () => {
    const r = rig('active');
    expect((await r.deliver(golden('invoice.paid'))).status).toBe(200);
    expect(await r.stored()).toMatchObject({ status: 'active', uid });
    expect(await r.claims()).toEqual({ role: 'editor', subscription: true });
    expect(await r.recorded()).toBe(1);
  });

  it('invoice.payment_failed stores the state Stripe has and takes the claim off; a later invoice.paid gives it back', async () => {
    const r = rig('active');
    await r.deliver(golden('invoice.paid'));
    r.state.status = 'past_due';
    expect((await r.deliver(golden('invoice.payment_failed'))).status).toBe(200);
    expect(await r.stored()).toMatchObject({ status: 'past_due' });
    expect(await r.claims()).toEqual({ role: 'editor' });
    r.state.status = 'active';
    await r.deliver(withId(golden('invoice.paid'), 'evt_test_golden_paid_again'));
    expect(await r.stored()).toMatchObject({ status: 'active' });
    expect(await r.claims()).toEqual({ role: 'editor', subscription: true });
    expect(await r.recorded()).toBe(3);
  });

  it('a duplicate delivery changes neither the subscription nor the claim and fetches nothing again', async () => {
    const r = rig('active');
    const paid = golden('invoice.paid');
    await r.deliver(paid);
    const fetched = r.state.fetches;
    r.state.status = 'past_due'; // Stripe has moved on, but a repeat of a recorded event must not look
    const again = await r.deliver(paid);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ duplicate: true });
    expect(await r.stored()).toMatchObject({ status: 'active' });
    expect(await r.claims()).toEqual({ role: 'editor', subscription: true });
    expect(r.state.fetches).toBe(fetched);
    expect(await r.recorded()).toBe(1);
  });

  it('an invoice event for an unpaid first invoice (incomplete) never gives the claim', async () => {
    const r = rig('incomplete');
    await r.deliver(golden('invoice.payment_failed'));
    expect(await r.stored()).toMatchObject({ status: 'incomplete' });
    expect(await r.claims()).toEqual({ role: 'editor' });
  });
});
