import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  createCheckoutSession,
  createEmbeddedCheckoutSession,
  customerIdempotencyKey,
  defineCheckoutConfig,
  ensureCustomer,
  replaceDeletedCustomer,
  type CheckoutLogEntry,
} from '../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createFakeStripe } from './support/fake-stripe.js';

const PAY = 'price_fakePayment1';
const UID = 'uid-fake-001';
const EMAIL = 'buyer.fake@example.test';

function setup(customerEmail?: (uid: string) => string | undefined | Promise<string | undefined>) {
  const fake = createFakeStripe();
  const store = createMemoryCustomerStore();
  const log: CheckoutLogEntry[] = [];
  const checkout = createCheckoutSession({
    stripe: fake.client,
    store,
    prices: { [PAY]: 'payment' },
    successUrls: ['https://app.example.test/done'],
    cancelUrls: ['https://app.example.test/cancel'],
    log: (entry) => log.push(entry),
    ...(customerEmail === undefined ? {} : { customerEmail }),
  });
  return { ...fake, store, log, checkout };
}

describe('customerEmail: the email of a new customer', () => {
  it('changes nothing when it is not set', async () => {
    const s = setup();
    expect(await s.checkout({ uid: UID, priceId: PAY })).toMatchObject({ ok: true });
    expect(s.customerCalls).toHaveLength(1);
    expect(s.customerCalls[0]?.params).toEqual({ metadata: { firebaseUid: UID } });
    expect(s.customerCalls[0]?.idempotencyKey).toBe(customerIdempotencyKey(UID));
  });

  it('is asked for the user id and set on the new customer by an update, the create request keeping the same idempotency key', async () => {
    const ask = vi.fn((uid: string) => (uid === UID ? EMAIL : undefined));
    const s = setup(ask);
    expect(await s.checkout({ uid: UID, priceId: PAY })).toMatchObject({ ok: true });
    expect(ask).toHaveBeenCalledExactlyOnceWith(UID);
    expect(s.customerCalls[0]?.params).toEqual({ metadata: { firebaseUid: UID } });
    expect(s.customerUpdates).toEqual([{ id: 'cus_fake1', email: EMAIL }]);
    expect(s.customerCalls[0]?.idempotencyKey).toBe(customerIdempotencyKey(UID));
  });

  it('may answer later, and an answer of nothing makes the customer with no email', async () => {
    const later = setup(() => Promise.resolve(EMAIL));
    await later.checkout({ uid: UID, priceId: PAY });
    expect(later.customerUpdates).toEqual([{ id: 'cus_fake1', email: EMAIL }]);
    const none = setup(() => Promise.resolve(undefined));
    expect(await none.checkout({ uid: UID, priceId: PAY })).toMatchObject({ ok: true });
    expect(none.customerCalls[0]?.params).toEqual({ metadata: { firebaseUid: UID } });
    expect(none.customerUpdates).toEqual([]);
  });

  it('is not asked, and nothing is sent, for a user who already has a customer', async () => {
    const ask = vi.fn(() => EMAIL);
    const s = setup(ask);
    await s.store.putIfAbsent(UID, 'cus_known1');
    expect(await s.checkout({ uid: UID, priceId: PAY })).toMatchObject({ ok: true });
    expect(ask).not.toHaveBeenCalled();
    expect(s.customerCalls).toHaveLength(0);
  });

  it.each([
    ['text with no @', 'buyer.fake.example.test'],
    ['text with two @', 'a@b@example.test'],
    ['nothing before the @', '@example.test'],
    ['no dot in the domain', 'buyer@localhost'],
    ['a space', 'buyer fake@example.test'],
    ['a line break', 'buyer@example.test\nbcc: x@example.test'],
    ['an empty string', ''],
    ['more than 512 characters', `${'a'.repeat(510)}@b.cd`],
    ['a number', 123 as unknown as string],
    ['an object', { email: EMAIL } as unknown as string],
  ])('refuses %s before Stripe is called, and the value is never logged', async (_, value) => {
    const s = setup(() => value);
    expect(await s.checkout({ uid: UID, priceId: PAY })).toEqual({
      ok: false,
      code: 'upstream_error',
    });
    expect(s.customerCalls).toHaveLength(0);
    expect(s.sessionCalls).toHaveLength(0);
    expect(await s.store.get(UID)).toBeUndefined();
    expect(JSON.stringify(s.log)).not.toContain('example.test');
  });

  it('refuses before Stripe is called when the function fails, and its message is never logged', async () => {
    const s = setup(() => {
      throw new Error(`no email for ${EMAIL}`);
    });
    expect(await s.checkout({ uid: UID, priceId: PAY })).toEqual({
      ok: false,
      code: 'upstream_error',
    });
    expect(s.customerCalls).toHaveLength(0);
    expect(JSON.stringify(s.log)).not.toContain(EMAIL);
  });

  it('is refused when the config is made if it is not a function', () => {
    const fake = createFakeStripe();
    expect(() =>
      defineCheckoutConfig({
        stripe: fake.client,
        store: createMemoryCustomerStore(),
        prices: { [PAY]: 'payment' },
        successUrls: ['https://app.example.test/done'],
        cancelUrls: ['https://app.example.test/cancel'],
        customerEmail: EMAIL as unknown as () => string,
      }),
    ).toThrow(TypeError);
  });

  it('is used by the embedded form too', async () => {
    const fake = createFakeStripe({
      session: { url: null, livemode: false, client_secret: 'cs_test_fake1_secret_fake' },
    });
    const embedded = createEmbeddedCheckoutSession({
      stripe: fake.client,
      store: createMemoryCustomerStore(),
      prices: { [PAY]: 'payment' },
      returnUrls: ['https://app.example.test/return'],
      customerEmail: () => EMAIL,
    });
    expect(await embedded({ uid: UID, priceId: PAY })).toMatchObject({ ok: true });
    expect(fake.customerUpdates).toEqual([{ id: 'cus_fake1', email: EMAIL }]);
  });

  it('is set on the customer that replaces a deleted one, and is never what finds a customer', async () => {
    const fake = createFakeStripe();
    const store = createMemoryCustomerStore();
    await store.putIfAbsent(UID, 'cus_deleted1');
    const updated: { id: string; email: string }[] = [];
    const deps = {
      stripe: {
        customers: {
          create: (
            params: Parameters<typeof fake.client.customers.create>[0],
            options: { readonly idempotencyKey: string },
          ) => fake.client.customers.create(params, options),
          retrieve: vi
            .fn()
            .mockResolvedValueOnce({ deleted: true })
            .mockResolvedValue({ deleted: false, email: null }),
          update: (id: string, params: { email: string }) => {
            updated.push({ id, email: params.email });
            return Promise.resolve({});
          },
        },
      },
      store,
      customerEmail: () => EMAIL,
    };
    expect(await replaceDeletedCustomer(deps, UID, 'cus_deleted1')).toMatchObject({
      created: true,
    });
    expect(fake.customerCalls[0]?.params).toEqual({ metadata: { firebaseUid: UID } });
    expect(updated).toEqual([{ id: 'cus_fake1', email: EMAIL }]);
    // the customer is found by the stored mapping only: no search call takes the email
    expect(Object.keys(deps.stripe.customers).sort()).toEqual(['create', 'retrieve', 'update']);
  });

  it('is left alone by ensureCustomer callers that do not set it', async () => {
    const fake = createFakeStripe();
    await ensureCustomer({ stripe: fake.client, store: createMemoryCustomerStore() }, UID);
    expect(fake.customerCalls[0]?.params).toEqual({ metadata: { firebaseUid: UID } });
  });
});

describe('a changed email never makes a second customer', () => {
  it('sends the same idempotency key whatever the email, so one user can have one customer only', async () => {
    const first = setup(() => 'first.fake@example.test');
    await first.checkout({ uid: UID, priceId: PAY });
    const other = setup(() => 'other.fake@example.test');
    await other.checkout({ uid: UID, priceId: PAY });
    expect(first.customerCalls[0]?.idempotencyKey).toBe(other.customerCalls[0]?.idempotencyKey);
    expect(first.customerCalls[0]?.idempotencyKey).toBe(customerIdempotencyKey(UID));
  });
});

describe('the installation guide on customerEmail', () => {
  const guide = readFileSync('docs/installation-guide.md', 'utf8');

  it('lists the setting with what it does, what is refused, and that an email never finds a customer', () => {
    expect(guide).toMatch(/^\| `customerEmail`/m);
    expect(guide).toContain('before Stripe is called');
    expect(guide).toContain('The kit never uses an email to find or link a customer.');
  });

  it('says what happens when the email changes for a user whose stored customer is missing, and that a failed update does not stop checkout', () => {
    expect(guide).toContain('the new email is set only if the customer has none');
    expect(guide).toContain('about 24 hours');
    expect(guide).toContain('`upstream_rejected`');
    expect(guide).toContain('a failed update does not stop the checkout');
  });
});
