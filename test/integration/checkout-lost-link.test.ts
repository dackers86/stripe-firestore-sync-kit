import Stripe from 'stripe';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createCheckoutSession,
  customerIdempotencyKey,
} from '../../src/checkout/create-session.js';
import { STRIPE_API_VERSION, createStripeClient } from '../../src/checkout/stripe-client.js';
import { TAG_KEY, createCleanup, integrationKey, runTag } from './support.js';
import {
  claim,
  expireRecorded,
  ifOwned,
  madeFor,
  recordingSessions,
  runCustomerStore,
} from './own.js';

const key = integrationKey();
const DONE = 'https://example.test/done';

describe.skipIf(key === undefined)(
  'checkout: the customer of a user whose stored link was lost, after the email changed, against the Stripe test API',
  () => {
    const cleanup = createCleanup();
    const tag = runTag();
    let stripe: Stripe;
    let price: string;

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
      const made = await stripe.prices.create({
        product: product.id,
        currency: 'gbp',
        unit_amount: 1000,
        metadata: { [TAG_KEY]: tag },
      });
      cleanup.add('archive price', () =>
        ifOwned(stripe.prices, made.id, (one) => stripe.prices.update(one, { active: false })),
      );
      price = made.id;
    }, 120_000);

    afterAll(async () => {
      await cleanup.run();
    }, 120_000);

    /** One user: a checkout function with an email, whose customer and sessions are removed at the end. */
    function userWith(name: string, email: string, store = runCustomerStore(() => stripe)) {
      const uid = `user_${tag}_${name}`;
      const recorded = recordingSessions(createStripeClient(key));
      cleanup.add('expire own sessions', () => expireRecorded(stripe, recorded.made, uid));
      const checkout = createCheckoutSession({
        stripe: recorded.client,
        store,
        prices: { [price]: 'payment' },
        successUrls: [DONE],
        cancelUrls: [DONE],
        customerEmail: () => email,
      });
      return { uid, store, buy: () => checkout({ uid, priceId: price }) };
    }

    /** The customers Stripe's search finds for the user id: what the kit looks up. */
    async function found(uid: string): Promise<string[]> {
      const result = await stripe.customers.search({
        query: `metadata['firebaseUid']:'${uid}'`,
        limit: 10,
      });
      return result.data.map((customer) => customer.id);
    }

    /**
     * A new customer shows in a search only after some time, and the search can show it, lose it and show it again for a while: wait until the same
     * count has been read three times in a row.
     */
    async function waitFor(uid: string, count: number): Promise<void> {
      const end = Date.now() + 240_000;
      let same = 0;
      while (same < 3) {
        if (Date.now() > end) throw new Error('the search did not settle in time');
        same = (await found(uid)).length === count ? same + 1 : 0;
        await new Promise((resolve) => setTimeout(resolve, 4000));
      }
    }

    /** Deletes a customer the kit made for this test's user, once it is shown to be made for that id; does nothing when it is already deleted. */
    async function removeKitMade(uid: string, id: string): Promise<void> {
      if ((await stripe.customers.retrieve(id)).deleted === true) return;
      await claim(stripe.customers, id, madeFor(uid));
      await ifOwned(stripe.customers, id, (one) => stripe.customers.del(one));
    }

    /**
     * A customer made under the user's idempotency key with other parameters than the kit sends now (here: with an email), and no stored record of
     * it. The kit's create then gets an idempotency error from Stripe, which is what makes it search.
     */
    async function lost(name: string) {
      const first = userWith(name, `first.${tag}@example.test`);
      const { id: original } = await stripe.customers.create(
        {
          email: `first.${tag}@example.test`,
          metadata: { [TAG_KEY]: tag, firebaseUid: first.uid },
        },
        { idempotencyKey: customerIdempotencyKey(first.uid) },
      );
      cleanup.add('delete customer made under the key', () => removeKitMade(first.uid, original));
      return { first, original };
    }

    it('links the one customer that carries the kit metadata when Stripe refuses the key, and makes no second one', async () => {
      const { first, original } = await lost('one');
      await waitFor(first.uid, 1);
      const again = userWith('one', `second.${tag}@example.test`, first.store);
      let answer = await again.buy();
      // a search that loses the customer for a moment gives the refusal, never another customer: ask again until it shows
      for (let tries = 0; !answer.ok && tries < 20; tries += 1) {
        expect(answer).toEqual({ ok: false, code: 'upstream_rejected' });
        await new Promise((resolve) => setTimeout(resolve, 4000));
        answer = await again.buy();
      }
      expect(answer.ok).toBe(true);
      // the customer Stripe holds is the one linked: a second one could not be made under the same key
      expect(await first.store.get(first.uid)).toBe(original);
    }, 300_000);

    it('keeps the refusal when two customers carry the metadata, and links none', async () => {
      const { first, original } = await lost('two');
      const other = await stripe.customers.create({
        metadata: { [TAG_KEY]: tag, firebaseUid: first.uid },
      });
      cleanup.add('delete customer', () =>
        ifOwned(stripe.customers, other.id, (one) => stripe.customers.del(one)),
      );
      await waitFor(first.uid, 2);
      const again = userWith('two', `second.${tag}@example.test`, first.store);
      expect(await again.buy()).toEqual({ ok: false, code: 'upstream_rejected' });
      expect(await first.store.get(first.uid)).toBeUndefined();
      expect(original).not.toBe(other.id);
    }, 300_000);

    it('keeps the refusal when the only customer was deleted, although a search may still show it', async () => {
      const { first, original } = await lost('gone');
      await waitFor(first.uid, 1);
      await removeKitMade(first.uid, original);
      const again = userWith('gone', `second.${tag}@example.test`, first.store);
      expect(await again.buy()).toEqual({ ok: false, code: 'upstream_rejected' });
      expect(await first.store.get(first.uid)).toBeUndefined();
    }, 300_000);
  },
);
