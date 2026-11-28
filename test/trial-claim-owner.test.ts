// A trial claim is given back only by the session that holds it (see TrialStore.releaseClaim).
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import * as kit from '../src/index.js';
import type { TrialStore } from '../src/checkout/types.js';
import type { EventStore } from '../src/webhook/store.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';
import { createFakeStripe } from './support/fake-stripe.js';
import { FAKE_SECRET, eventBody, header } from './support/sign.js';

const PRICE = 'price_fakeSubscription1';
const UID = 'user_1';
const NOW_MS = Date.parse('2026-11-28T10:00:00Z');
const DOC = `stripeTrials/${createHash('sha256').update(`${UID}\n${PRICE}`).digest('hex')}`;

/** Checkout and the expired-session handler over one pretend Stripe account and one trial store. */
function world(trials: TrialStore, events: EventStore = kit.createMemoryEventStore()) {
  let time = NOW_MS;
  const fake = createFakeStripe({ clock: () => time });
  const checkout = kit.createCheckoutSession({
    stripe: fake.client,
    store: kit.createMemoryCustomerStore(),
    trials,
    prices: { [PRICE]: 'subscription' },
    options: { [PRICE]: { trialDays: 14 } },
    successUrls: ['https://app.example.test/done'],
    cancelUrls: ['https://app.example.test/back'],
    now: () => time,
    sleep: () => Promise.resolve(),
  });
  const handlers = kit.createSessionHandlers({
    erased: false,
    trials,
    sessions: kit.createFirestoreSessionStore(createFakePaymentDb()),
    stripe: {
      checkout: {
        sessions: {
          retrieve: (id) => {
            const session = fake.sessions.find((one) => one.id === id);
            if (session === undefined) return Promise.reject(new Error('no such session'));
            return Promise.resolve({
              id,
              status: session.status,
              mode: 'subscription',
              livemode: false,
              created: session.created,
              expires_at: session.created + 100,
              metadata: session.metadata,
            });
          },
        },
      },
    },
  });
  const webhook = kit.createWebhookHandler({
    endpointSecret: FAKE_SECRET,
    store: events,
    handlers,
    now: () => NOW_MS,
  });
  const expiry = (eventId: string, session: string) => {
    const body = eventBody({
      id: eventId,
      type: 'checkout.session.expired',
      data: { object: { id: session } },
    });
    return webhook({
      method: 'POST',
      headers: { 'stripe-signature': header(FAKE_SECRET, Math.floor(NOW_MS / 1000), body) },
      rawBody: body,
    });
  };
  /** A checkout an hour after the last: the trial days of the session it made, if it made one with a trial. */
  const buy = async () => {
    time += 3_600_000;
    const before = fake.sessionCalls.length;
    await checkout({ uid: UID, priceId: PRICE });
    expect(fake.sessionCalls).toHaveLength(before + 1);
    return fake.sessionCalls.at(-1)?.subscription_data?.trial_period_days;
  };
  /** The buyer pays the session and the subscription is later canceled. */
  const payAndCancel = (session: string) => {
    expect(fake.pay(session, 'trialing')).toBe(true);
    for (const one of fake.subscriptions) (one as { status: string }).status = 'canceled';
  };
  return { fake, expiry, buy, payAndCancel };
}

const stores: [string, () => TrialStore][] = [
  ['memory', () => kit.createMemoryTrialStore()],
  ['Firestore (fake)', () => kit.createFirestoreTrialStore(createFakePaymentDb())],
];

describe.each(stores)('the claim of a later session (%s trial store)', (_, make) => {
  async function twoSessions(events?: EventStore) {
    const w = world(make(), events);
    expect(await w.buy()).toBe(14);
    await w.fake.client.checkout.sessions.expire('cs_test_fake1');
    return w;
  }

  it('stays when a second event with another id arrives for the earlier session, so there is no second trial', async () => {
    const w = await twoSessions();
    await w.expiry('evt_test_a', 'cs_test_fake1');
    expect(await w.buy()).toBe(14); // session 1 expired unused: its trial is offered again
    expect((await w.expiry('evt_test_b', 'cs_test_fake1')).status).toBe(200);
    w.payAndCancel('cs_test_fake2');
    expect(await w.buy()).toBeUndefined();
  });

  it('stays when an event is repeated because its record could not be written after the work was done', async () => {
    const memory = kit.createMemoryEventStore();
    let failing = true;
    const events: EventStore = {
      runOnce: async (record, work) => {
        if (!failing) return memory.runOnce(record, work);
        failing = false;
        await work();
        throw new Error('the record was not written');
      },
    };
    const w = await twoSessions(events);
    expect((await w.expiry('evt_test_a', 'cs_test_fake1')).status).toBe(500);
    expect(await w.buy()).toBe(14);
    expect((await w.expiry('evt_test_a', 'cs_test_fake1')).status).toBe(200);
    w.payAndCancel('cs_test_fake2');
    expect(await w.buy()).toBeUndefined();
  });

  it('is given back when its own session expires', async () => {
    const w = await twoSessions();
    await w.expiry('evt_test_a', 'cs_test_fake1');
    expect(await w.buy()).toBe(14);
    await w.fake.client.checkout.sessions.expire('cs_test_fake2');
    await w.expiry('evt_test_c', 'cs_test_fake2');
    expect(await w.buy()).toBe(14);
  });
});

describe('a claim stored before claims had an id', () => {
  function legacy() {
    const db = createFakePaymentDb();
    db.docs.set(DOC, { uid: UID, priceId: PRICE, claimed: true, claimedAt: 1 });
    return { db, trials: kit.createFirestoreTrialStore(db) };
  }

  it('is given back by a session that carries no claim id, and by no session that carries one', async () => {
    const t = legacy();
    await t.trials.releaseClaim(UID, PRICE, 'claim_of_another');
    expect(t.db.docs.get(DOC)?.['claimed']).toBe(true);
    await t.trials.releaseClaim(UID, PRICE, undefined);
    expect(t.db.docs.get(DOC)?.['claimed']).toBe(false);
  });

  it('is not what a session without a claim id frees once the trial is claimed again', async () => {
    const t = legacy();
    await t.trials.releaseClaim(UID, PRICE, undefined);
    expect(await t.trials.claim(UID, PRICE, 'claim_new')).toBe(true);
    await t.trials.releaseClaim(UID, PRICE, undefined);
    expect(t.db.docs.get(DOC)).toMatchObject({ claimed: true, claimId: 'claim_new' });
  });
});

describe('a trial store without releaseClaim', () => {
  const old = { claim: () => Promise.resolve(true), release: () => Promise.resolve() } as never;

  it('is refused when the part is created', () => {
    expect(() => world(old)).toThrow('releaseClaim');
    expect(() =>
      kit.createSessionHandlers({
        erased: false,
        trials: old,
        sessions: kit.createFirestoreSessionStore(createFakePaymentDb()),
        stripe: { checkout: { sessions: { retrieve: () => Promise.reject(new Error('no')) } } },
      }),
    ).toThrow('trials must provide releaseClaim');
  });
});
