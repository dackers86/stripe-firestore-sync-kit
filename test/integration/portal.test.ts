import Stripe from 'stripe';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { STRIPE_API_VERSION } from '../../src/checkout/stripe-client.js';
import { createPortalSession } from '../../src/portal/create-session.js';
import { createPortalStripeClient } from '../../src/portal/stripe-client.js';
import { TAG_KEY, createCleanup, integrationKey, runTag } from './support.js';
import { ifOwned, runCustomerStore } from './own.js';

const key = integrationKey();
const RETURN_URL = 'https://example.test/account';

describe.skipIf(key === undefined)('billing portal session, against the Stripe test API', () => {
  const cleanup = createCleanup();
  const tag = runTag();
  const uid = `user_${tag}`;
  let stripe: Stripe;
  let configuration: string;
  let customer: Stripe.Customer;
  let store: ReturnType<typeof runCustomerStore>;

  beforeAll(async () => {
    stripe = new Stripe(key ?? '', { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 3 });
    store = runCustomerStore(() => stripe);
    // the account may have no default portal configuration, so the test brings its own; Stripe cannot delete one, only deactivate it
    const made = await stripe.billingPortal.configurations.create({
      features: { invoice_history: { enabled: true } },
      metadata: { [TAG_KEY]: tag },
    });
    configuration = made.id;
    cleanup.add('deactivate portal configuration', () =>
      ifOwned(stripe.billingPortal.configurations, made.id, (one) =>
        stripe.billingPortal.configurations.update(one, { active: false }),
      ),
    );
    customer = await stripe.customers.create({ metadata: { [TAG_KEY]: tag, firebaseUid: uid } });
    cleanup.add('delete customer', () =>
      ifOwned(stripe.customers, customer.id, (one) => stripe.customers.del(one)),
    );
    await store.putIfAbsent(uid, customer.id);
  }, 120_000);

  afterAll(async () => {
    await cleanup.run();
  }, 120_000);

  const portalFor = () => {
    const client = createPortalStripeClient(key);
    const create = vi.spyOn(client.billingPortal.sessions, 'create');
    const portal = createPortalSession({
      stripe: client,
      store,
      returnUrls: [RETURN_URL],
      configuration,
    });
    return { portal, create };
  };

  it("answers a Stripe url for the signed-in user's own customer", async () => {
    const { portal, create } = portalFor();
    const result = await portal({ uid });
    expect(result).toMatchObject({ ok: true });
    const url = new URL(result.ok ? result.url : '');
    expect(url.protocol).toBe('https:');
    expect(url.hostname).toBe('billing.stripe.com');
    expect(create.mock.calls).toEqual([
      [{ customer: customer.id, return_url: RETURN_URL, configuration }],
    ]);
  });

  it('refuses a user with no customer, and creates none', async () => {
    const { portal, create } = portalFor();
    const stranger = `${uid}_stranger`;
    expect(await portal({ uid: stranger })).toEqual({ ok: false, code: 'no_customer' });
    expect(create).not.toHaveBeenCalled();
    expect(await store.get(stranger)).toBeUndefined();
    const since = await stripe.customers
      .list({ created: { gte: customer.created }, limit: 100 })
      .autoPagingToArray({ limit: 10_000 });
    expect(since.filter((one) => one.metadata['firebaseUid'] === stranger)).toEqual([]);
  });
});
