import Stripe from 'stripe';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createCheckoutSession,
  type CheckoutConfigInput,
} from '../../src/checkout/create-session.js';
import { STRIPE_API_VERSION, createStripeClient } from '../../src/checkout/stripe-client.js';
import { TAG_KEY, createCleanup, integrationKey, runTag } from './support.js';
import {
  claim,
  expireRecorded,
  ifOwned,
  madeFor,
  owned,
  recordingSessions,
  runCustomerStore,
} from './own.js';

const key = integrationKey();
const DONE = 'https://example.test/done';

describe.skipIf(key === undefined)(
  'checkout: session lifetime, buyer email, price groups and held-subscription status, against the Stripe test API',
  () => {
    const cleanup = createCleanup();
    const tag = runTag();
    let stripe: Stripe;
    let oneOff: string;
    let monthlyA: string;
    let monthlyB: string;

    beforeAll(async () => {
      stripe = new Stripe(key ?? '', { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 3 });
      const product = await stripe.products.create({
        name: `Kit test ${tag}`,
        metadata: { [TAG_KEY]: tag },
      });
      cleanup.add('archive product', () =>
        ifOwned(stripe.products, product.id, (one) =>
          stripe.products.update(one, { active: false }),
        ),
      );
      const price = async (extra: Partial<Stripe.PriceCreateParams>) => {
        const made = await stripe.prices.create({
          product: product.id,
          currency: 'gbp',
          unit_amount: 1000,
          metadata: { [TAG_KEY]: tag },
          ...extra,
        });
        cleanup.add('archive price', () =>
          ifOwned(stripe.prices, made.id, (one) => stripe.prices.update(one, { active: false })),
        );
        return made.id;
      };
      oneOff = await price({});
      monthlyA = await price({ recurring: { interval: 'month' } });
      monthlyB = await price({ recurring: { interval: 'month' }, unit_amount: 2000 });
    }, 120_000);

    afterAll(async () => {
      await cleanup.run();
    }, 120_000);

    /** The kit makes the customers itself here: each is tagged on proof that it was made for this test's user id, then deleted. */
    function kitMade(uid: string, store: ReturnType<typeof runCustomerStore>): void {
      cleanup.add('delete customer made by the kit', async () => {
        const id = await store.get(uid);
        // a test may have deleted it already, and a deleted customer has nothing left to claim
        if (id === undefined || (await stripe.customers.retrieve(id)).deleted === true) return;
        await claim(stripe.customers, id, madeFor(uid));
        await ifOwned(stripe.customers, id, (one) => stripe.customers.del(one));
      });
    }

    /** A checkout function for one user: its sessions are recorded and expired at the end, before the customer is deleted. */
    function checkoutFor(
      name: string,
      over: Partial<CheckoutConfigInput> = {},
      shared?: ReturnType<typeof runCustomerStore>,
    ) {
      const uid = `user_${tag}_${name}`;
      const store = shared ?? runCustomerStore(() => stripe);
      if (shared === undefined) kitMade(uid, store);
      const recorded = recordingSessions(createStripeClient(key));
      cleanup.add('expire own sessions', () => expireRecorded(stripe, recorded.made, uid));
      const checkout = createCheckoutSession({
        stripe: recorded.client,
        store,
        prices: { [oneOff]: 'payment', [monthlyA]: 'subscription', [monthlyB]: 'subscription' },
        successUrls: [DONE],
        cancelUrls: [DONE],
        ...over,
      });
      return {
        uid,
        store,
        made: recorded.made,
        buy: (priceId: string) => checkout({ uid, priceId }),
        session: async (id: string) => stripe.checkout.sessions.retrieve(id),
        theSession: async () => {
          const [id] = [...recorded.made];
          if (id === undefined) throw new Error('no session was made');
          return stripe.checkout.sessions.retrieve(id);
        },
      };
    }

    /** A customer of the test with a working test card on file; deleting it ends its subscriptions. */
    async function payingCustomer(uid: string): Promise<string> {
      const customer = await stripe.customers.create({
        metadata: { [TAG_KEY]: tag, firebaseUid: uid },
      });
      cleanup.add('delete customer', () =>
        ifOwned(stripe.customers, customer.id, (one) => stripe.customers.del(one)),
      );
      const method = await stripe.paymentMethods.attach('pm_card_visa', {
        customer: await owned(stripe.customers, customer.id),
      });
      await stripe.customers.update(await owned(stripe.customers, customer.id), {
        invoice_settings: { default_payment_method: method.id },
      });
      return customer.id;
    }

    describe('session lifetime (expires_at)', () => {
      // a subscription's time is fixed for each ten-minute window of the idempotency key, counted from the window's end,
      // and held 10 minutes and the margin under 24 hours; a one-off payment's time counts from the call
      const cases: readonly [string, () => string, number][] = [
        ['one-off, shortest', () => oneOff, 30],
        ['one-off, longest', () => oneOff, 1440],
        ['subscription, an hour', () => monthlyA, 60],
        ['subscription, longest', () => monthlyA, 1440],
        ['subscription, shortest', () => monthlyA, 30],
      ];
      it.each(cases)(
        'Stripe accepts the time the kit sends (%s)',
        async (name, price, minutes) => {
          const t = checkoutFor(`life${String(minutes)}${String(name.length)}`, {
            sessionLifetimeMinutes: minutes,
          });
          const answer = await t.buy(price());
          expect(answer.ok).toBe(true);
          const session = await t.theSession();
          const seconds = session.expires_at - session.created;
          // the kit keeps 30 seconds inside Stripe's limits; the call itself takes a few seconds at most
          const windowed = price() === monthlyA ? 600 : 0;
          const wanted = Math.min(Math.max(minutes * 60, 1830), 86_370 - windowed);
          expect(seconds).toBeGreaterThanOrEqual(wanted - 30);
          expect(seconds).toBeLessThanOrEqual(wanted + windowed + 5);
          expect(session.status).toBe('open');
        },
        120_000,
      );

      it('without the option Stripe keeps its own 24 hours', async () => {
        const t = checkoutFor('lifenone');
        expect((await t.buy(monthlyA)).ok).toBe(true);
        const session = await t.theSession();
        const seconds = session.expires_at - session.created;
        expect(seconds).toBeGreaterThan(86_000);
        expect(seconds).toBeLessThanOrEqual(86_400);
      }, 120_000);

      it('a retry with another lifetime in the same ten minutes leaves one open session', async () => {
        const first = checkoutFor('liferetry', { sessionLifetimeMinutes: 60 });
        const second = checkoutFor('liferetry', { sessionLifetimeMinutes: 90 }, first.store);
        const one = await first.buy(monthlyA);
        const two = await second.buy(monthlyA);
        const three = await Promise.all([first.buy(monthlyA), second.buy(monthlyA)]);
        expect(one.ok).toBe(true);
        for (const answer of [two, ...three]) {
          if (!answer.ok) expect(['session_conflict', 'upstream_error']).toContain(answer.code);
        }
        const customerId = await first.store.get(first.uid);
        const all = await stripe.checkout.sessions.list({ customer: customerId ?? '', limit: 100 });
        const open = all.data.filter((session) => session.status === 'open');
        expect(open.length).toBeLessThanOrEqual(1);
        const ids = new Set([...first.made, ...second.made]);
        for (const session of all.data) expect(ids.has(session.id)).toBe(true);
      }, 120_000);
    });

    describe('email for a new customer', () => {
      it('the new customer and the Checkout page carry the email; a known customer keeps its own', async () => {
        const email = `buyer.${tag}@example.test`;
        let asked = 0;
        const t = checkoutFor('email', {
          customerEmail: () => {
            asked += 1;
            return email;
          },
        });
        expect((await t.buy(monthlyA)).ok).toBe(true);
        const id = await t.store.get(t.uid);
        const customer = await stripe.customers.retrieve(id ?? '');
        expect('deleted' in customer ? undefined : customer.email).toBe(email);
        const session = await t.theSession();
        expect(session.customer_details?.email ?? session.customer_email).toBe(email);
        expect((await t.buy(oneOff)).ok).toBe(true);
        expect(asked).toBe(1);
      }, 120_000);

      it('without the option the customer has no email', async () => {
        const t = checkoutFor('noemail');
        expect((await t.buy(oneOff)).ok).toBe(true);
        const customer = await stripe.customers.retrieve((await t.store.get(t.uid)) ?? '');
        expect('deleted' in customer ? undefined : customer.email).toBeNull();
      }, 120_000);

      it('a lost mapping with another email links the same customer again and keeps its email', async () => {
        const first = checkoutFor('emailgap', { customerEmail: () => `first.${tag}@example.test` });
        expect((await first.buy(oneOff)).ok).toBe(true);
        const original = await first.store.get(first.uid);
        cleanup.add('delete customer made by the kit', async () => {
          await claim(stripe.customers, original ?? '', madeFor(first.uid));
          await ifOwned(stripe.customers, original ?? '', (one) => stripe.customers.del(one));
        });
        await first.store.remove(first.uid); // the mapping is lost, the Stripe customer stays
        const again = checkoutFor(
          'emailgap',
          { customerEmail: () => `second.${tag}@example.test` },
          first.store,
        );
        const answer = await again.buy(oneOff);
        // the create request carries no email, so Stripe replays its first answer for the key
        expect(answer.ok).toBe(true);
        expect(await first.store.get(first.uid)).toBe(original);
        const customer = await stripe.customers.retrieve(original ?? '');
        expect('deleted' in customer ? undefined : customer.email).toBe(
          `first.${tag}@example.test`,
        );
      }, 120_000);
    });

    describe('promotion codes and automatic tax on a session', () => {
      it('the options reach the session Stripe made', async () => {
        const t = checkoutFor('promo', {
          options: { [oneOff]: { allowPromotionCodes: true } },
        });
        expect((await t.buy(oneOff)).ok).toBe(true);
        expect((await t.theSession()).allow_promotion_codes).toBe(true);
      }, 120_000);
    });

    describe('price groups and the state shown for a held subscription', () => {
      const groups = () => ({ plans: [monthlyA, monthlyB] });

      it('a held active subscription refuses the other price of the group and says active', async () => {
        const uid = `user_${tag}_heldactive`;
        const customerId = await payingCustomer(uid);
        const store = runCustomerStore(() => stripe);
        await store.putIfAbsent(uid, customerId);
        const sub = await stripe.subscriptions.create({
          customer: customerId,
          items: [{ price: monthlyA }],
          metadata: { [TAG_KEY]: tag, firebaseUid: uid },
        });
        expect(sub.status).toBe('active');
        const t = checkoutFor('heldactive', { priceGroups: groups() }, store);
        expect(await t.buy(monthlyB)).toEqual({
          ok: false,
          code: 'already_subscribed',
          status: 'active',
        });
        expect(await t.buy(monthlyA)).toEqual({
          ok: false,
          code: 'already_subscribed',
          status: 'active',
        });
        expect(t.made.size).toBe(0);
      }, 120_000);

      it('a trial says trialing', async () => {
        const uid = `user_${tag}_heldtrial`;
        const customerId = await payingCustomer(uid);
        const store = runCustomerStore(() => stripe);
        await store.putIfAbsent(uid, customerId);
        await stripe.subscriptions.create({
          customer: customerId,
          items: [{ price: monthlyA }],
          trial_period_days: 7,
          metadata: { [TAG_KEY]: tag, firebaseUid: uid },
        });
        const t = checkoutFor('heldtrial', { priceGroups: groups() }, store);
        expect(await t.buy(monthlyB)).toEqual({
          ok: false,
          code: 'already_subscribed',
          status: 'trialing',
        });
      }, 120_000);

      it('a subscription still waiting for its first payment refuses a Checkout session as payment_pending', async () => {
        const uid = `user_${tag}_pending`;
        const customer = await stripe.customers.create({
          metadata: { [TAG_KEY]: tag, firebaseUid: uid },
        });
        cleanup.add('delete customer', () =>
          ifOwned(stripe.customers, customer.id, (one) => stripe.customers.del(one)),
        );
        const store = runCustomerStore(() => stripe);
        await store.putIfAbsent(uid, customer.id);
        const sub = await stripe.subscriptions.create({
          customer: customer.id,
          items: [{ price: monthlyA }],
          payment_behavior: 'default_incomplete',
          metadata: { [TAG_KEY]: tag, firebaseUid: uid },
        });
        expect(sub.status).toBe('incomplete');
        const t = checkoutFor('pending', { priceGroups: groups() }, store);
        expect(await t.buy(monthlyA)).toEqual({ ok: false, code: 'payment_pending' });
        expect(await t.buy(monthlyB)).toEqual({ ok: false, code: 'payment_pending' });
      }, 120_000);

      it('without a group the other price is still sold to a holder of the first', async () => {
        const uid = `user_${tag}_nogroup`;
        const customerId = await payingCustomer(uid);
        const store = runCustomerStore(() => stripe);
        await store.putIfAbsent(uid, customerId);
        await stripe.subscriptions.create({
          customer: customerId,
          items: [{ price: monthlyA }],
          metadata: { [TAG_KEY]: tag, firebaseUid: uid },
        });
        const t = checkoutFor('nogroup', {}, store);
        expect((await t.buy(monthlyB)).ok).toBe(true);
      }, 120_000);

      it('an open session for one price of the group is expired when the user asks for the other', async () => {
        let ahead = 0;
        const t = checkoutFor('opengroup', {
          priceGroups: groups(),
          now: () => Date.now() + ahead,
        });
        expect((await t.buy(monthlyA)).ok).toBe(true);
        const [firstId] = [...t.made];
        ahead = 61_000; // a change inside the first minute is refused as a conflict
        const second = await t.buy(monthlyB);
        expect(second.ok).toBe(true);
        expect((await t.session(firstId ?? '')).status).toBe('expired');
        const customerId = await t.store.get(t.uid);
        const all = await stripe.checkout.sessions.list({ customer: customerId ?? '', limit: 100 });
        expect(all.data.filter((session) => session.status === 'open').length).toBe(1);
      }, 120_000);
    });
  },
);
