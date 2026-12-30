import { describe, expect, it, vi } from 'vitest';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { customerIdempotencyKey } from '../src/checkout/create-session.js';
import {
  createPaymentSheet,
  type PaymentSheetLogEntry,
} from '../src/payment-sheet/create-payment-sheet.js';
import { createSubscriptionSheet } from '../src/payment-sheet/create-subscription-sheet.js';
import { createFakePaymentSheetStripe } from './support/fake-payment-sheet-stripe.js';
import { createFakeSubscriptionSheetStripe } from './support/fake-subscription-sheet-stripe.js';

const UID = 'uid-fake-001';
const EMAIL = 'buyer.fake@example.test';
const ONE_OFF = 'price_oneoff1';
const RECURRING = 'price_recurring1';

/** The customer calls a sheet client needs for the email: what the customer holds now, and the update. Nothing here touches the network. */
function emailCalls(held: string | null = null, failUpdate = false) {
  const updates: { id: string; email: string }[] = [];
  return {
    updates,
    calls: {
      retrieve: () => Promise.resolve({ deleted: false, email: held }),
      update: (id: string, params: { readonly email: string }) => {
        if (failUpdate) return Promise.reject(new Error('update refused'));
        updates.push({ id, email: params.email });
        return Promise.resolve({});
      },
    },
  };
}

type Ask = (uid: string) => string | undefined | Promise<string | undefined>;

function paymentSheet(ask?: Ask, held: string | null = null, failUpdate = false, withCalls = true) {
  const fake = createFakePaymentSheetStripe();
  const email = emailCalls(held, failUpdate);
  const logs: PaymentSheetLogEntry[] = [];
  const sheet = createPaymentSheet({
    stripe: {
      ...fake.client,
      customers: { ...fake.client.customers, ...(withCalls ? email.calls : {}) },
    },
    store: createMemoryCustomerStore(),
    prices: { [ONE_OFF]: 'payment' },
    log: (entry) => logs.push(entry),
    ...(ask === undefined ? {} : { customerEmail: ask }),
  });
  return { fake, sheet, logs, updates: email.updates };
}

function subscriptionSheet(
  ask?: Ask,
  held: string | null = null,
  failUpdate = false,
  withCalls = true,
) {
  const fake = createFakeSubscriptionSheetStripe();
  const email = emailCalls(held, failUpdate);
  const sheet = createSubscriptionSheet({
    stripe: {
      ...fake.client,
      customers: { ...fake.client.customers, ...(withCalls ? email.calls : {}) },
    },
    store: createMemoryCustomerStore(),
    prices: { [RECURRING]: 'subscription' },
    sleep: () => Promise.resolve(),
    ...(ask === undefined ? {} : { customerEmail: ask }),
  });
  return { fake, sheet, updates: email.updates };
}

const SHEETS = [
  { name: 'payment sheet', make: paymentSheet, priceId: ONE_OFF },
  { name: 'subscription sheet', make: subscriptionSheet, priceId: RECURRING },
] as const;

for (const { name, make, priceId } of SHEETS) {
  describe(`${name}: customerEmail`, () => {
    it('creates the customer with the metadata only, then sets the email by an update', async () => {
      const ask = vi.fn((uid: string) => (uid === UID ? EMAIL : undefined));
      const s = make(ask);
      expect(await s.sheet({ uid: UID, priceId })).toMatchObject({ ok: true });
      expect(ask).toHaveBeenCalledExactlyOnceWith(UID);
      expect(s.fake.customerCalls[0]?.params).toEqual({ metadata: { firebaseUid: UID } });
      expect(s.fake.customerCalls[0]?.idempotencyKey).toBe(customerIdempotencyKey(UID));
      expect(s.updates).toEqual([{ id: 'cus_fake1', email: EMAIL }]);
    });

    it('changes nothing when it is not set', async () => {
      const s = make();
      expect(await s.sheet({ uid: UID, priceId })).toMatchObject({ ok: true });
      expect(s.updates).toEqual([]);
    });

    it('sets no email when the answer is nothing', async () => {
      const s = make(() => Promise.resolve(undefined));
      expect(await s.sheet({ uid: UID, priceId })).toMatchObject({ ok: true });
      expect(s.updates).toEqual([]);
    });

    it('never overwrites an email the customer holds', async () => {
      const s = make(() => EMAIL, 'kept@example.test');
      expect(await s.sheet({ uid: UID, priceId })).toMatchObject({ ok: true });
      expect(s.updates).toEqual([]);
    });

    it('goes on when the update fails', async () => {
      const s = make(() => EMAIL, null, true);
      expect(await s.sheet({ uid: UID, priceId })).toMatchObject({ ok: true });
    });

    it('goes on with a client that cannot read or update a customer', async () => {
      const s = make(() => EMAIL, null, false, false);
      expect(await s.sheet({ uid: UID, priceId })).toMatchObject({ ok: true });
    });

    it('asks for no email for a customer that already exists', async () => {
      const ask = vi.fn(() => EMAIL);
      const s = make(ask);
      await s.sheet({ uid: UID, priceId });
      await s.sheet({ uid: UID, priceId });
      expect(ask).toHaveBeenCalledTimes(1);
    });

    it('refuses with upstream_error before Stripe is called when the answer is not an email address or the function fails', async () => {
      for (const ask of [
        () => 'not an email',
        () => Promise.reject(new Error('boom')),
        () => 'a@b.c\nd',
      ]) {
        const s = make(ask);
        expect(await s.sheet({ uid: UID, priceId })).toEqual({ ok: false, code: 'upstream_error' });
        expect(s.fake.customerCalls).toEqual([]);
      }
    });

    it('rejects a customerEmail that is not a function when the sheet is built', () => {
      expect(() => make('x@example.test' as unknown as Ask)).toThrow(
        'customerEmail must be a function',
      );
    });
  });
}
