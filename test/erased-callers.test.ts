import { describe, expect, it } from 'vitest';
import { createCheckoutSession } from '../src/checkout/create-session.js';
import { createCustomerOnUserCreated } from '../src/auth/customer-on-user-created.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createMemoryErasedStore } from '../src/erasure/erased-memory-store.js';
import type { ErasedUserStore } from '../src/erasure/erased-types.js';
import { createPaymentSheet } from '../src/payment-sheet/create-payment-sheet.js';
import { createSubscriptionSheet } from '../src/payment-sheet/create-subscription-sheet.js';
import { createPortalSession } from '../src/portal/create-session.js';
import { createFakePaymentSheetStripe } from './support/fake-payment-sheet-stripe.js';
import { createFakePortalStripe } from './support/fake-portal-stripe.js';
import { createFakeStripe } from './support/fake-stripe.js';
import { createFakeSubscriptionSheetStripe } from './support/fake-subscription-sheet-stripe.js';

const UID = 'uid-fake-001';
const ONCE = 'price_oneoff1';
const MONTHLY = 'price_recurring1';
const prices = { [ONCE]: 'payment', [MONTHLY]: 'subscription' } as const;
const url = 'https://app.example/ok';

type Answer = { readonly ok: true } | { readonly ok: false; readonly code: string };

/** Each function a signed-in user can call, with a way to tell how often it reached Stripe. */
const callers = (erased: ErasedUserStore | false | undefined) => {
  const given = erased === undefined ? {} : { erased };
  const surface = (
    make: (store: ReturnType<typeof createMemoryCustomerStore>) => {
      call: () => Promise<Answer>;
      reached: () => number;
    },
  ) => {
    const store = createMemoryCustomerStore();
    return { store, ...make(store) };
  };
  const checkout = (priceId: string) =>
    surface((store) => {
      const fake = createFakeStripe();
      const make = createCheckoutSession({
        stripe: fake.client,
        store,
        prices,
        successUrls: [url],
        cancelUrls: [url],
        sleep: () => Promise.resolve(),
        ...given,
      });
      return {
        call: () => make({ uid: UID, priceId }),
        reached: () => fake.customerCalls.length + fake.sessionCalls.length,
      };
    });
  return {
    'Checkout, one payment': checkout(ONCE),
    'Checkout, a subscription': checkout(MONTHLY),
    'the payment sheet': surface((store) => {
      const fake = createFakePaymentSheetStripe();
      const make = createPaymentSheet({ stripe: fake.client, store, prices, ...given });
      return {
        call: () => make({ uid: UID, priceId: ONCE }),
        reached: () => fake.priceCalls.length + fake.customerCalls.length,
      };
    }),
    'the subscription sheet': surface((store) => {
      const fake = createFakeSubscriptionSheetStripe();
      const make = createSubscriptionSheet({ stripe: fake.client, store, prices, ...given });
      return {
        call: () => make({ uid: UID, priceId: MONTHLY }),
        reached: () => fake.priceCalls.length + fake.customerCalls.length,
      };
    }),
    'the portal': surface(() => {
      const fake = createFakePortalStripe();
      const make = createPortalSession({
        stripe: fake.client,
        // a mapping that an unfinished erasure has left
        store: { get: () => Promise.resolve('cus_fake1') },
        returnUrls: [url],
        ...given,
      });
      return { call: () => make({ uid: UID }), reached: () => fake.sessionCalls.length };
    }),
  };
};

const NAMES = Object.keys(callers(undefined)) as (keyof ReturnType<typeof callers>)[];

describe.each(NAMES)('a token issued before the user was erased: %s', (name) => {
  it('is refused with user_erased before the store or Stripe is touched', async () => {
    const erased = createMemoryErasedStore();
    await erased.mark(UID);
    const target = callers(erased)[name];
    expect(await target.call()).toEqual({ ok: false, code: 'user_erased' });
    expect(target.reached()).toBe(0);
    expect(await target.store.get(UID)).toBeUndefined();
  });

  it('is given nothing when the user is erased while the call runs', async () => {
    let reads = 0;
    const target = callers({
      ...createMemoryErasedStore(),
      isErased: () => Promise.resolve((reads += 1) > 1),
    })[name];
    expect(await target.call()).toEqual({ ok: false, code: 'user_erased' });
    expect(target.reached()).toBeGreaterThan(0);
  });

  it.each([1, 2])('is given nothing when read %i of the erased store fails', async (nth) => {
    let reads = 0;
    const target = callers({
      ...createMemoryErasedStore(),
      isErased: () =>
        (reads += 1) === nth ? Promise.reject(new Error('down')) : Promise.resolve(false),
    })[name];
    expect(await target.call()).toEqual({ ok: false, code: 'upstream_error' });
    if (nth === 1) expect(target.reached()).toBe(0);
  });

  it('answers as before for a user who is not marked, and without a store', async () => {
    const erased = createMemoryErasedStore();
    await erased.mark('uid-another');
    expect((await callers(erased)[name].call()).ok).toBe(true);
    expect((await callers(undefined)[name].call()).ok).toBe(true);
  });

  it('is served with `erased: false`, the deliberate choice of no store', async () => {
    expect((await callers(false)[name].call()).ok).toBe(true);
  });

  it('is served again once the mark is cleared for a new user with the same id', async () => {
    const erased = createMemoryErasedStore();
    await erased.mark(UID);
    await erased.clear(UID);
    expect((await callers(erased)[name].call()).ok).toBe(true);
  });

  it('cannot be built with an erased option that cannot be asked', () => {
    for (const bad of [null, {}, { isErased: true }]) {
      expect(() => callers(bad as unknown as ErasedUserStore)).toThrow(
        'erased must provide isErased',
      );
    }
  });
});

describe('the user-created handler', () => {
  it('takes `erased: false` and makes the customer', async () => {
    const fake = createFakeStripe();
    const store = createMemoryCustomerStore();
    const run = createCustomerOnUserCreated({ stripe: fake.client, store, erased: false });
    await run({ data: { uid: UID } });
    expect(await store.get(UID)).toBeDefined();
  });

  it('still refuses a store it cannot clear a mark in', () => {
    const stripe = createFakeStripe().client;
    const store = createMemoryCustomerStore();
    for (const erased of [true, {}, null]) {
      expect(() => createCustomerOnUserCreated({ stripe, store, erased } as never)).toThrow(
        'erased must provide clear',
      );
    }
  });
});
