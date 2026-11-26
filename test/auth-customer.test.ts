import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { createCheckoutSession, customerIdempotencyKey } from '../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createFirestoreCustomerStore } from '../src/checkout/firestore-customer-store.js';
import {
  createCustomerOnUserCreated,
  type AuthCustomerLogEntry,
} from '../src/auth/customer-on-user-created.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';
import { createFakeStripe, type FakeStripeOptions } from './support/fake-stripe.js';

/** A fake Auth event of the shape the Identity trigger hands over: an event id and the user record. */
const userEvent = (uid: string, over: Record<string, unknown> = {}) => ({
  id: 'evt-auth-1',
  data: { uid, email: 'person@example.test', displayName: 'A Person', ...over },
});

function setup(stripeOptions: FakeStripeOptions = {}) {
  const fake = createFakeStripe(stripeOptions);
  const store = createMemoryCustomerStore();
  const logs: AuthCustomerLogEntry[] = [];
  const onCreated = createCustomerOnUserCreated({
    stripe: fake.client,
    store,
    log: (e) => logs.push(e),
  });
  return { ...fake, store, logs, onCreated };
}

describe('the Auth user-created customer trigger', () => {
  it('creates one customer with only the user id in its metadata and the hashed idempotency key, and records the mapping', async () => {
    const t = setup();
    await t.onCreated(userEvent('user_1'));
    expect(t.customerCalls).toEqual([
      {
        params: { metadata: { firebaseUid: 'user_1' } },
        idempotencyKey: customerIdempotencyKey('user_1'),
      },
    ]);
    expect(await t.store.get('user_1')).toMatch(/^cus_/);
    expect(JSON.stringify(t.customerCalls)).not.toMatch(/person@example|A Person/); // no email and no name ever go to Stripe
  });

  it('creates no second customer for a repeat delivery of the same event, or for another event of the same user', async () => {
    const t = setup();
    await t.onCreated(userEvent('user_1'));
    await t.onCreated(userEvent('user_1'));
    await t.onCreated({ ...userEvent('user_1'), id: 'evt-auth-2' });
    expect(t.customerCalls).toHaveLength(1);
    expect(t.logs.map((l) => l.code)).toEqual([
      'customer_created',
      'customer_exists',
      'customer_exists',
    ]);
  });

  it('creates one customer when two deliveries of the same event run at the same time', async () => {
    const t = setup();
    await Promise.all([t.onCreated(userEvent('user_1')), t.onCreated(userEvent('user_1'))]);
    expect(await t.store.get('user_1')).toMatch(/^cus_/);
    expect(new Set(t.customerCalls.map((c) => c.idempotencyKey)).size).toBe(1); // whatever was asked, it was asked under one key, so Stripe answers one customer
  });

  it('gives each user their own customer', async () => {
    const t = setup();
    await t.onCreated(userEvent('user_1'));
    await t.onCreated(userEvent('user_2'));
    expect(t.customerCalls).toHaveLength(2);
    expect(await t.store.get('user_1')).not.toBe(await t.store.get('user_2'));
  });

  it('lets the first checkout reuse the customer the trigger made, from a Firestore mapping too', async () => {
    for (const makeStore of [
      () => createMemoryCustomerStore(),
      () => createFirestoreCustomerStore(createFakePaymentDb()),
    ]) {
      const fake = createFakeStripe();
      const store = makeStore();
      await createCustomerOnUserCreated({ stripe: fake.client, store })(userEvent('uid-fake-001'));
      const checkout = createCheckoutSession({
        stripe: fake.client,
        store,
        prices: { price_fakeOne1: 'payment' },
        successUrls: ['https://app.example.test/done'],
        cancelUrls: ['https://app.example.test/back'],
      });
      expect(await checkout({ uid: 'uid-fake-001', priceId: 'price_fakeOne1' })).toMatchObject({
        ok: true,
      });
      expect(fake.customerCalls).toHaveLength(1);
      expect(fake.sessionCalls[0]?.customer).toBe(await store.get('uid-fake-001'));
    }
  });

  it('lets the trigger reuse the customer that a first checkout made, when the checkout came first', async () => {
    const fake = createFakeStripe();
    const store = createMemoryCustomerStore();
    const checkout = createCheckoutSession({
      stripe: fake.client,
      store,
      prices: { price_fakeOne1: 'payment' },
      successUrls: ['https://app.example.test/done'],
      cancelUrls: ['https://app.example.test/back'],
    });
    await checkout({ uid: 'uid-fake-001', priceId: 'price_fakeOne1' });
    await createCustomerOnUserCreated({ stripe: fake.client, store })(userEvent('uid-fake-001'));
    expect(fake.customerCalls).toHaveLength(1);
  });

  it('throws a fixed message only: no text, property or cause of the Stripe error reaches the thrown error or the log', async () => {
    // Made-up text in the places a Stripe error carries it. The key-shaped part is built at run time so that no file contains one.
    const fragment = 'sk_' + 'test_' + '****abcd';
    const stripeError = Object.assign(new Error(`Invalid API Key provided: ${fragment}`), {
      type: 'StripeAuthenticationError',
      requestId: 'req_fake_secret_marker',
      raw: { message: `Invalid API Key provided: ${fragment}` },
    });
    const logs: AuthCustomerLogEntry[] = [];
    const thrown: unknown = await createCustomerOnUserCreated({
      stripe: createFakeStripe({ failCustomer: stripeError }).client,
      store: createMemoryCustomerStore(),
      log: (e) => logs.push(e),
    })(userEvent('user_1')).catch((error: unknown) => error);
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).not.toBe(stripeError);
    expect((thrown as Error).message).toBe('customer creation failed');
    expect(thrown).not.toHaveProperty('cause');
    const seen = inspect(thrown, { depth: 10, showHidden: true }) + JSON.stringify(logs);
    for (const text of ['Invalid API Key', 'abcd', 'req_fake', 'StripeAuthenticationError']) {
      expect(seen, text).not.toContain(text);
    }
    expect(logs).toEqual([{ code: 'upstream_error' }]);
  });

  it('rejects, with nothing recorded, when Stripe fails, so a retry runs again; the retry creates the customer', async () => {
    const fake = createFakeStripe({ failCustomer: new Error('stripe down') });
    const store = createMemoryCustomerStore();
    const logs: AuthCustomerLogEntry[] = [];
    await expect(
      createCustomerOnUserCreated({ stripe: fake.client, store, log: (e) => logs.push(e) })(
        userEvent('user_1'),
      ),
    ).rejects.toThrow('customer creation failed');
    expect(await store.get('user_1')).toBeUndefined();
    expect(logs.at(-1)).toEqual({ code: 'upstream_error' });
    const healthy = createFakeStripe();
    await createCustomerOnUserCreated({ stripe: healthy.client, store })(userEvent('user_1'));
    expect(await store.get('user_1')).toMatch(/^cus_/);
  });

  it('keeps one customer when the store fails after Stripe answered and the event is delivered again', async () => {
    const fake = createFakeStripe();
    const db = createFakePaymentDb();
    const store = createFirestoreCustomerStore(db);
    const onCreated = createCustomerOnUserCreated({ stripe: fake.client, store });
    db.failNextCommit = new Error('store down');
    await expect(onCreated(userEvent('user_1'))).rejects.toThrow();
    await onCreated(userEvent('user_1')); // the retry: Stripe answers the same customer for the same key
    expect(new Set(fake.customerCalls.map((c) => c.idempotencyKey)).size).toBe(1);
    expect(await store.get('user_1')).toMatch(/^cus_/);
  });

  it('skips an event with no usable user id, writing and calling nothing', async () => {
    const t = setup();
    for (const event of [
      { id: 'e', data: {} },
      { id: 'e', data: { uid: '' } },
      { id: 'e', data: { uid: 42 } },
      { id: 'e', data: { uid: 'has/slash' } },
      { id: 'e', data: { uid: 'x'.repeat(129) } },
      { id: 'e' },
      {},
      null,
      'text',
    ]) {
      await t.onCreated(event as never);
    }
    expect(t.customerCalls).toEqual([]);
    expect(t.logs.every((l) => l.code === 'invalid_user')).toBe(true);
    expect(t.logs).toHaveLength(9);
  });

  it('logs fixed codes only: no user id, email, customer id or error message', async () => {
    const t = setup();
    await t.onCreated(userEvent('user_1'));
    await t.onCreated(userEvent('user_1'));
    await t.onCreated({ id: 'e', data: { uid: '' } });
    const text = JSON.stringify(t.logs);
    for (const secret of ['user_1', 'person@example', 'cus_', 'A Person'])
      expect(text).not.toContain(secret);
    for (const entry of t.logs) expect(Object.keys(entry)).toEqual(['code']);
  });

  it('never lets a failing logger change the outcome', async () => {
    const fake = createFakeStripe();
    const store = createMemoryCustomerStore();
    await createCustomerOnUserCreated({
      stripe: fake.client,
      store,
      log: () => {
        throw new Error('logger down');
      },
    })(userEvent('user_1'));
    expect(await store.get('user_1')).toMatch(/^cus_/);
  });

  it('refuses an unusable Stripe client or store when it is created', () => {
    const fake = createFakeStripe();
    expect(() =>
      createCustomerOnUserCreated({ stripe: {} as never, store: createMemoryCustomerStore() }),
    ).toThrow(TypeError);
    expect(() => createCustomerOnUserCreated({ stripe: fake.client, store: {} as never })).toThrow(
      TypeError,
    );
  });
});
