// Payment and Checkout session handlers that overlap, on instances whose clocks differ.
import { describe, expect, it } from 'vitest';
import * as kit from '../src/index.js';
import type { SessionState } from '../src/payments/types.js';
import type { WebhookEvent } from '../src/webhook/handler.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';

const event = (type: string, object: Record<string, unknown>): WebhookEvent => ({
  id: 'evt_test_1',
  type,
  livemode: false,
  data: { object },
});

/** The first fetch is held on its way back with what it read; `during` runs before it arrives. */
function held<State>(initial: State) {
  let state = initial;
  let during: (() => Promise<unknown>) | undefined;
  let fetches = 0;
  return {
    fetch: async (): Promise<State> => {
      fetches += 1;
      const seen = state;
      const run = during;
      during = undefined;
      await run?.();
      return seen;
    },
    set: (next: State) => (state = next),
    during: (run: () => Promise<unknown>) => (during = run),
    fetches: () => fetches,
  };
}

describe('overlapping payment handlers', () => {
  function world(status: string) {
    const db = createFakePaymentDb();
    const stripe = held({ status, amount: 100 });
    const handlers = (offset: number) =>
      kit.createPaymentHandlers({
        erased: false,
        payments: kit.createFirestorePaymentStore(db),
        now: () => 1_800_000_000_000 + offset,
        stripe: {
          paymentIntents: {
            retrieve: async (id: string) => {
              const seen = await stripe.fetch();
              return {
                id,
                ...seen,
                currency: 'gbp',
                livemode: false,
                created: 1,
                customer: 'cus_test_1',
                metadata: { firebaseUid: 'user_1' },
              };
            },
          },
        },
      })['payment_intent.succeeded'];
    const handle = (offset: number) =>
      handlers(offset)?.(event('payment_intent.succeeded', { id: 'pi_test_1' }));
    const stored = () => db.docs.get('stripePayments/pi_test_1');
    return { stripe, handle, stored };
  }

  it.each([
    ['processing', 'requires_action'],
    ['requires_action', 'processing'],
    ['succeeded', 'succeeded'],
    ['canceled', 'canceled'],
  ])('ends in the newer state when a slow fetch of %s is overtaken by %s', async (older, newer) => {
    const w = world(older);
    await w.handle(0);
    w.stripe.during(async () => {
      w.stripe.set({ status: newer, amount: 200 });
      await w.handle(0);
    });
    // the slow instance's clock is an hour ahead
    await w.handle(3_600_000);
    expect(w.stored()).toMatchObject({ status: newer, amount: 200 });
    expect(w.stripe.fetches()).toBe(4);
  });

  it('stores the newer state at once when the later fetch comes from a clock that is behind', async () => {
    const w = world('processing');
    await w.handle(5_000);
    w.stripe.set({ status: 'succeeded', amount: 100 });
    await w.handle(0);
    expect(w.stored()).toMatchObject({ status: 'succeeded' });
  });

  it('throws when the record changes during every fetch, so that the event is sent again', async () => {
    const w = world('processing');
    let others = 0;
    const again = (): Promise<unknown> => {
      w.stripe.during(async () => {
        others += 1;
        await w.handle(0);
        if (others < 5) void again();
      });
      return Promise.resolve();
    };
    await again();
    await expect(w.handle(0)).rejects.toMatchObject({ name: 'WriteConflictError' });
  });
});

describe('overlapping Checkout session handlers', () => {
  it('keeps the newer fields when a slow fetch of an expired session arrives last', async () => {
    const db = createFakePaymentDb();
    const stripe = held({ expires_at: 100 });
    const released: string[] = [];
    const handlers = (offset: number) =>
      kit.createSessionHandlers({
        erased: false,
        sessions: kit.createFirestoreSessionStore(db),
        now: () => 1_800_000_000_000 + offset,
        trials: {
          claim: () => Promise.resolve(true),
          releaseClaim: (uid, price) => Promise.resolve(void released.push(`${uid} ${price}`)),
        },
        stripe: {
          checkout: {
            sessions: {
              retrieve: async (id) => {
                const seen = await stripe.fetch();
                return {
                  id,
                  ...seen,
                  status: 'expired',
                  mode: 'subscription',
                  livemode: false,
                  created: 1,
                  metadata: { firebaseUid: 'user_1', trialPriceId: 'price_test_1' },
                };
              },
            },
          },
        },
      });
    const handle = (offset: number) =>
      handlers(offset)['checkout.session.expired']?.(
        event('checkout.session.expired', { id: 'cs_test_1' }),
      );
    await handle(0);
    released.length = 0;
    stripe.during(async () => {
      stripe.set({ expires_at: 200 });
      await handle(0);
      released.length = 0;
    });
    await handle(3_600_000);
    expect(
      (db.docs.get('stripeCheckoutSessions/cs_test_1') as unknown as SessionState).expiresAt,
    ).toBe(200);
    // the slow handler gave the trial back once, however often it fetched
    expect(released).toEqual(['user_1 price_test_1']);
  });
});

describe('the handlers refuse a store without the revision', () => {
  it('names what is missing', () => {
    expect(() =>
      kit.createPaymentHandlers({
        erased: false,
        stripe: { paymentIntents: { retrieve: () => Promise.reject(new Error('no')) } },
        payments: { apply: () => Promise.resolve('written') } as never,
      }),
    ).toThrow('payments must provide revision and apply');
    expect(() =>
      kit.createSessionHandlers({
        erased: false,
        stripe: { checkout: { sessions: { retrieve: () => Promise.reject(new Error('no')) } } },
        sessions: { apply: () => Promise.resolve('written') } as never,
      }),
    ).toThrow('sessions must provide revision and apply');
  });
});
