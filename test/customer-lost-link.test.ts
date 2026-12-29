import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createCheckoutSession, ensureCustomer } from '../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import type { StripeClient } from '../src/checkout/types.js';
import { createMemoryErasedStore } from '../src/erasure/erased-memory-store.js';
import { createFakeStripe } from './support/fake-stripe.js';

const PAY = 'price_fakePayment1';
const UID = 'uid-fake-001';

interface Held {
  readonly id: string;
  readonly metadata: Record<string, string>;
  deleted: boolean;
  email?: string;
}

/** An error shaped like the one Stripe's library throws when a key is reused with other parameters. */
function conflict(): Error {
  return Object.assign(new Error('fake conflict'), {
    statusCode: 400,
    type: 'StripeIdempotencyError',
    raw: { type: 'idempotency_error' },
  });
}

interface Options {
  readonly search?: 'works' | 'lags' | 'fails' | 'more' | 'missing';
  readonly createFails?: Error;
  /** Stripe refuses a key that was used before, as when the first request carried other parameters (for example a customer made with an email by an earlier version). */
  readonly refuseReplay?: boolean;
  /** `customers.update` rejects with an error. */
  readonly updateFails?: boolean;
}

/** Stripe's customers as the kit sees them: a key reused with other parameters is refused, search and retrieve read what was made. */
function fakeCustomers(options: Options = {}) {
  const held: Held[] = [];
  const keys = new Map<string, { sent: string; id: string }>();
  const created: { params: unknown; key: string }[] = [];
  const queries: string[] = [];
  const updates: { id: string; email: string }[] = [];
  const customers: StripeClient['customers'] = {
    create: (params, { idempotencyKey }) => {
      created.push({ params, key: idempotencyKey });
      if (options.createFails) return Promise.reject(options.createFails);
      const sent = JSON.stringify(params);
      const first = keys.get(idempotencyKey);
      if (first !== undefined)
        return first.sent === sent && options.refuseReplay !== true
          ? Promise.resolve({ id: first.id })
          : Promise.reject(conflict());
      const id = `cus_fake${String(held.length + 1)}`;
      held.push({ id, metadata: { ...params.metadata }, deleted: false });
      keys.set(idempotencyKey, { sent, id });
      return Promise.resolve({ id });
    },
    retrieve: (id) => {
      const c = held.find((h) => h.id === id);
      return Promise.resolve({ deleted: c?.deleted ?? true, email: c?.email ?? null });
    },
    update: (id, params) => {
      updates.push({ id, email: params.email });
      if (options.updateFails === true) return Promise.reject(new Error('update refused'));
      const c = held.find((h) => h.id === id);
      if (c !== undefined) c.email = params.email;
      return Promise.resolve({});
    },
    ...(options.search === 'missing'
      ? {}
      : {
          search: ({ query }: { query: string }) => {
            queries.push(query);
            if (options.search === 'fails')
              return Promise.reject(new Error('search is not available'));
            if (options.search === 'lags')
              return Promise.resolve({ customers: [], hasMore: false });
            return Promise.resolve({
              customers: held.map((c) => ({ id: c.id, metadata: c.metadata })),
              hasMore: options.search === 'more',
            });
          },
        }),
  };
  return { customers, held, created, queries, updates };
}

function setup(options: Options = {}, email = 'first.fake@example.test') {
  const fake = createFakeStripe();
  const stripeCustomers = fakeCustomers(options);
  const store = createMemoryCustomerStore();
  const erased = createMemoryErasedStore();
  const stripe: StripeClient = { ...fake.client, customers: stripeCustomers.customers };
  const make = (customerEmail: () => string | undefined) =>
    createCheckoutSession({
      stripe,
      store,
      erased,
      prices: { [PAY]: 'payment' },
      successUrls: ['https://app.example.test/done'],
      cancelUrls: ['https://app.example.test/cancel'],
      customerEmail,
    });
  return { ...stripeCustomers, store, erased, stripe, make, checkout: make(() => email) };
}

/** The first checkout makes the customer; its record is then lost, as when a document is deleted by hand. */
async function lostLink(options: Options = {}) {
  const s = setup({ refuseReplay: true, ...options });
  expect(await s.checkout({ uid: UID, priceId: PAY })).toMatchObject({ ok: true });
  const original = await s.store.get(UID);
  expect(original).toBe('cus_fake1');
  const emptyStore = createMemoryCustomerStore();
  const again = createCheckoutSession({
    stripe: s.stripe,
    store: emptyStore,
    erased: s.erased,
    prices: { [PAY]: 'payment' },
    successUrls: ['https://app.example.test/done'],
    cancelUrls: ['https://app.example.test/cancel'],
    customerEmail: () => 'second.fake@example.test',
  });
  return { ...s, store: emptyStore, again };
}

describe('the search fallback, when Stripe refuses the key of an earlier request', () => {
  it('finds the customer the kit made by its metadata, links it, and makes no second customer', async () => {
    const s = await lostLink();
    expect(await s.again({ uid: UID, priceId: PAY })).toMatchObject({ ok: true });
    expect(await s.store.get(UID)).toBe('cus_fake1');
    expect(s.held).toHaveLength(1);
    expect(s.created).toHaveLength(2); // the refused attempt used the same key; nothing was made
    expect(s.created[1]?.key).toBe(s.created[0]?.key);
    expect(s.queries).toEqual([`metadata['firebaseUid']:'${UID}'`]);
    expect(s.queries.join()).not.toContain('example.test');
  });

  it('asks for the configured customer metadata too, and escapes quotes and backslashes', async () => {
    const stripeCustomers = fakeCustomers({ refuseReplay: true });
    const store = createMemoryCustomerStore();
    const odd = "uid|a'b\\c";
    const deps = {
      stripe: { customers: stripeCustomers.customers },
      store,
      customerMetadata: { app: 'shop' },
    };
    await ensureCustomer({ ...deps, customerEmail: () => 'a.b@example.test' }, odd);
    await store.remove(odd);
    await ensureCustomer({ ...deps, customerEmail: () => 'c.d@example.test' }, odd);
    expect(stripeCustomers.queries).toEqual([
      "metadata['app']:'shop' AND metadata['firebaseUid']:'uid|a\\'b\\\\c'",
    ]);
    expect(stripeCustomers.held).toHaveLength(1);
  });

  it('does not link a customer whose metadata is not exactly the expected one (letter case)', async () => {
    const s = await lostLink();
    const [only] = s.held;
    if (only === undefined) throw new Error('no customer');
    only.metadata['firebaseUid'] = UID.toUpperCase();
    expect(await s.again({ uid: UID, priceId: PAY })).toEqual({
      ok: false,
      code: 'upstream_rejected',
    });
    expect(await s.store.get(UID)).toBeUndefined();
  });

  it.each([
    ['search finds nothing yet', 'lags'],
    ['search fails', 'fails'],
    ['search is not available on the client', 'missing'],
    ['search says there are more results', 'more'],
  ] as const)('keeps the refusal when %s', async (_name, search) => {
    const s = await lostLink({ search });
    expect(await s.again({ uid: UID, priceId: PAY })).toEqual({
      ok: false,
      code: 'upstream_rejected',
    });
    expect(await s.store.get(UID)).toBeUndefined();
    expect(s.held).toHaveLength(1);
  });

  it('keeps the refusal when several customers match, and links none', async () => {
    const s = await lostLink();
    s.held.push({ id: 'cus_fakeOther', metadata: { firebaseUid: UID }, deleted: false });
    expect(await s.again({ uid: UID, priceId: PAY })).toEqual({
      ok: false,
      code: 'upstream_rejected',
    });
    expect(await s.store.get(UID)).toBeUndefined();
  });

  it('keeps the refusal when the only match was deleted in Stripe (a search can lag behind a deletion)', async () => {
    const s = await lostLink();
    const [only] = s.held;
    if (only === undefined) throw new Error('no customer');
    only.deleted = true;
    expect(await s.again({ uid: UID, priceId: PAY })).toEqual({
      ok: false,
      code: 'upstream_rejected',
    });
    expect(await s.store.get(UID)).toBeUndefined();
  });

  it('links nothing for an erased user', async () => {
    const s = await lostLink();
    await s.erased.mark(UID);
    const deps = { stripe: { customers: s.stripe.customers }, store: s.store, erased: s.erased };
    await expect(
      ensureCustomer({ ...deps, customerEmail: () => 'x.y@example.test' }, UID),
    ).rejects.toMatchObject({
      type: 'StripeIdempotencyError',
    });
    expect(await s.store.get(UID)).toBeUndefined();
  });

  it('searches only after the idempotency refusal, never after another failure', async () => {
    for (const error of [
      Object.assign(new Error('x'), { statusCode: 400, type: 'StripeInvalidRequestError' }),
      Object.assign(new Error('x'), { statusCode: 500, type: 'StripeAPIError' }),
      Object.assign(new Error('x'), { statusCode: 429, type: 'StripeRateLimitError' }),
    ]) {
      const stripeCustomers = fakeCustomers({ createFails: error });
      const store = createMemoryCustomerStore();
      await expect(ensureCustomer({ stripe: stripeCustomers, store }, UID)).rejects.toBe(error);
      expect(stripeCustomers.queries).toEqual([]);
    }
  });

  it('gives the sign-in trigger and a checkout with an email one customer, whoever is first', async () => {
    const stripeCustomers = fakeCustomers();
    const base = createMemoryCustomerStore();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow = {
      ...base,
      get: (uid: string) => base.get(uid),
      putIfAbsent: async (uid: string, id: string) => {
        await gate;
        return base.putIfAbsent(uid, id);
      },
    };
    // the trigger makes the customer with no email but has not recorded it yet
    const trigger = ensureCustomer({ stripe: stripeCustomers, store: slow }, UID);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const checkout = await ensureCustomer(
      { stripe: stripeCustomers, store: base, customerEmail: () => 'late.fake@example.test' },
      UID,
    );
    release();
    const fromTrigger = await trigger;
    expect(checkout.customerId).toBe('cus_fake1');
    expect(fromTrigger.customerId).toBe('cus_fake1');
    expect(stripeCustomers.held).toHaveLength(1);
    expect(await base.get(UID)).toBe('cus_fake1');
  });
});

describe('the installation guide on a lost customer link', () => {
  const guide = readFileSync('docs/installation-guide.md', 'utf8');

  it('says the kit searches by its own metadata only after the refusal, never by email, and when it keeps the refusal', () => {
    expect(guide).toContain('searches Stripe for the customer by the metadata');
    expect(guide).toContain('exactly one');
    expect(guide).toContain('Customers: read');
  });
});

describe('a changed email after a lost customer link', () => {
  it('replays the creation under the same key, links the same customer and does not search', async () => {
    const s = await lostLink({ refuseReplay: false });
    expect(await s.again({ uid: UID, priceId: PAY })).toMatchObject({ ok: true });
    expect(await s.store.get(UID)).toBe('cus_fake1');
    expect(s.held).toHaveLength(1);
    expect(s.queries).toEqual([]);
    expect(s.created).toHaveLength(2);
    expect(s.created[1]?.key).toBe(s.created[0]?.key);
    // the email is never part of the create request
    expect(JSON.stringify(s.created)).not.toContain('example.test');
  });

  it('sets the email with an update only when the customer has none: the first email stays', async () => {
    const s = await lostLink({ refuseReplay: false });
    expect(s.held[0]?.email).toBe('first.fake@example.test');
    expect(s.updates).toEqual([{ id: 'cus_fake1', email: 'first.fake@example.test' }]);
    await s.again({ uid: UID, priceId: PAY });
    expect(s.updates).toHaveLength(1);
    expect(s.held[0]?.email).toBe('first.fake@example.test');
  });

  it('sets the email when the customer made earlier has none', async () => {
    const s = await lostLink({ refuseReplay: false });
    delete s.held[0]?.email;
    await s.again({ uid: UID, priceId: PAY });
    expect(s.held[0]?.email).toBe('second.fake@example.test');
  });

  it('does not block the checkout when the update fails, and logs no address', async () => {
    const stripeCustomers = fakeCustomers({ updateFails: true });
    const fake = createFakeStripe();
    const logs: unknown[] = [];
    const checkout = createCheckoutSession({
      stripe: { ...fake.client, customers: stripeCustomers.customers },
      store: createMemoryCustomerStore(),
      prices: { [PAY]: 'payment' },
      successUrls: ['https://app.example.test/done'],
      cancelUrls: ['https://app.example.test/cancel'],
      customerEmail: () => 'first.fake@example.test',
      log: (entry) => logs.push(entry),
    });
    expect(await checkout({ uid: UID, priceId: PAY })).toMatchObject({ ok: true });
    expect(stripeCustomers.updates).toHaveLength(1);
    expect(JSON.stringify(logs)).not.toContain('example.test');
  });

  it('makes the customer with no email call when the client cannot update', async () => {
    const stripeCustomers = fakeCustomers();
    const withoutUpdate: StripeClient['customers'] = {
      create: (params, options) => stripeCustomers.customers.create(params, options),
      retrieve: (id) =>
        stripeCustomers.customers.retrieve?.(id) ?? Promise.resolve({ deleted: true }),
    };
    const result = await ensureCustomer(
      {
        stripe: { customers: withoutUpdate },
        store: createMemoryCustomerStore(),
        customerEmail: () => 'a.b@example.test',
      },
      UID,
    );
    expect(result).toEqual({ customerId: 'cus_fake1', created: true });
    expect(stripeCustomers.updates).toEqual([]);
  });
});
