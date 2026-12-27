// Invoice, upcoming preview, refund and dispute handlers that overlap, on instances whose clocks differ.
import { describe, expect, it } from 'vitest';
import * as kit from '../src/index.js';
import type { WebhookEvent } from '../src/webhook/handler.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';

const HOUR = 3_600_000;
const event = (type: string, object: Record<string, unknown>): WebhookEvent => ({
  id: 'evt_test_1',
  type,
  livemode: false,
  data: { object },
});

/** What "Stripe" holds. `during` runs once, while the next fetch is on its way back with what it already read. */
function held<State extends object>(initial: State) {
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
    read: () => state,
    set: (next: Partial<State>) => (state = { ...state, ...next }),
    during: (run: () => Promise<unknown>) => (during = run),
    fetches: () => fetches,
  };
}

const invoiceObject = (id: string, seen: { status: string; amount: number }) => ({
  id,
  status: seen.status,
  amount_due: seen.amount,
  amount_paid: 0,
  currency: 'gbp',
  livemode: false,
  created: 1,
  customer: 'cus_test_1',
  subscription: 'sub_test_1',
  subscription_metadata: { firebaseUid: 'user_1' },
});

describe('overlapping invoice handlers', () => {
  function world() {
    const db = createFakePaymentDb();
    const stripe = held({ status: 'open', amount: 100 });
    const make = (offset: number) =>
      kit.createInvoiceHandlers({
        erased: false,
        invoices: kit.createFirestoreInvoiceStore(db),
        now: () => 1_800_000_000_000 + offset,
        stripe: {
          invoices: {
            retrieve: async (id) => invoiceObject(id, await stripe.fetch()),
            createPreview: async () => invoiceObject('upcoming', await stripe.fetch()),
          },
        },
      });
    const paid = (offset: number) =>
      make(offset)['invoice.finalized']?.(event('invoice.finalized', { id: 'in_test_1' }));
    const upcoming = (offset: number) =>
      make(offset)['invoice.upcoming']?.(event('invoice.upcoming', { subscription: 'sub_test_1' }));
    return { db, stripe, paid, upcoming };
  }

  it.each([
    ['open', 'uncollectible'],
    ['paid', 'paid'],
    ['void', 'void'],
  ])('ends in the newer state when a slow fetch of %s is overtaken by %s', async (older, newer) => {
    const w = world();
    w.stripe.set({ status: older });
    await w.paid(0);
    w.stripe.during(async () => {
      w.stripe.set({ status: newer, amount: 200 });
      await w.paid(0);
    });
    await w.paid(HOUR);
    expect(w.db.docs.get('stripeInvoices/in_test_1')).toMatchObject({
      status: newer,
      amountDue: 200,
    });
    expect(w.stripe.fetches()).toBe(4);
  });

  it('keeps the newer preview of the next invoice', async () => {
    const w = world();
    await w.upcoming(0);
    w.stripe.during(async () => {
      w.stripe.set({ amount: 300 });
      await w.upcoming(0);
    });
    await w.upcoming(HOUR);
    expect(w.db.docs.get('stripeInvoices/upcoming_sub_test_1')).toMatchObject({ amountDue: 300 });
  });
});

describe.each(['payment', 'invoice'] as const)(
  'overlapping refund and dispute handlers on the %s document',
  (kind) => {
    const DOC = kind === 'payment' ? 'stripePayments/pi_test_1' : 'stripeInvoices/in_test_1';
    function world() {
      const db = createFakePaymentDb();
      db.docs.set(DOC, { status: 'succeeded', firebaseUid: 'user_1' });
      const stripe = held({ refunded: 40, dispute: 'needs_response' });
      const make = (offset: number) =>
        kit.createFlagHandlers({
          erased: false,
          flags: kit.createFirestorePaymentFlagStore(db),
          invoiceFlags: kit.createFirestorePaymentFlagStore(db, { collection: 'stripeInvoices' }),
          now: () => 1_800_000_000_000 + offset,
          stripe: {
            charges: {
              retrieve: async (id) => {
                const seen = await stripe.fetch();
                return {
                  id,
                  payment_intent: 'pi_test_1',
                  created: 1,
                  amount: 100,
                  amount_refunded: seen.refunded,
                  refunded: seen.refunded >= 100,
                  livemode: false,
                };
              },
            },
            disputes: {
              retrieve: async (id) => {
                const seen = await stripe.fetch();
                return {
                  id,
                  charge: 'ch_test_1',
                  created: 1,
                  payment_intent: 'pi_test_1',
                  livemode: false,
                  status: seen.dispute,
                };
              },
            },
            // a payment of a subscription invoice has no user id of its own
            paymentIntents: {
              retrieve: (id) =>
                Promise.resolve({
                  id,
                  status: 'succeeded',
                  amount: 100,
                  currency: 'gbp',
                  livemode: false,
                  created: 1,
                  customer: null,
                  metadata: {},
                }),
            },
            invoices: {
              forPayment: () =>
                Promise.resolve(invoiceObject('in_test_1', { status: 'paid', amount: 100 })),
            },
          },
        });
      const refund = (offset: number) =>
        make(offset)['charge.refunded']?.(event('charge.refunded', { id: 'ch_test_1' }));
      const dispute = (offset: number) =>
        make(offset)['charge.dispute.updated']?.(
          event('charge.dispute.updated', { id: 'dp_test_1' }),
        );
      return { db, stripe, refund, dispute, stored: () => db.docs.get(DOC) };
    }

    // A handler reads once to learn the payment and once for each document it tries to write: the payment's, then, there being none, the invoice's.
    const reads = kind === 'payment' ? 2 : 3;
    // A dispute handler reads the dispute, then its charge (for the payment's age), then once for each document it tries to write.
    const disputeReads = reads + 1;

    /** Runs `later` while the last of those fetches, the one that is written, is on its way back. */
    function overtake(w: ReturnType<typeof world>, later: () => Promise<unknown>, left = reads) {
      if (left === 1) {
        w.stripe.during(later);
        return;
      }
      w.stripe.during(() => {
        overtake(w, later, left - 1);
        return Promise.resolve();
      });
    }

    it.each([
      [40, 100],
      [100, 0],
    ])('keeps the refund of %i overtaken by %i, as a failed refund takes it down', async (a, b) => {
      const w = world();
      w.stripe.set({ refunded: a });
      await w.refund(0);
      overtake(w, async () => {
        w.stripe.set({ refunded: b });
        await w.refund(0);
      });
      await w.refund(HOUR);
      expect(w.stored()).toMatchObject({ amountRefunded: b, fullyRefunded: b >= 100 });
    });

    it('keeps the newer dispute status', async () => {
      const w = world();
      await w.dispute(0);
      overtake(
        w,
        async () => {
          w.stripe.set({ dispute: 'won' });
          await w.dispute(0);
        },
        disputeReads,
      );
      await w.dispute(HOUR);
      expect(w.stored()).toMatchObject({ disputed: true, disputeStatus: 'won' });
    });

    it('stores the later state at once from a clock that is behind', async () => {
      const w = world();
      await w.refund(HOUR);
      await w.dispute(HOUR);
      w.stripe.set({ refunded: 100, dispute: 'lost' });
      await w.refund(0);
      await w.dispute(0);
      expect(w.stored()).toMatchObject({ amountRefunded: 100, disputeStatus: 'lost' });
    });

    it('does not make a dispute write fetch again because a refund was written meanwhile', async () => {
      const w = world();
      overtake(w, () => w.refund(0) ?? Promise.resolve(), disputeReads);
      await w.dispute(0);
      expect(w.stored()).toMatchObject({ disputed: true, amountRefunded: 40 });
      expect(w.stripe.fetches()).toBe(disputeReads + reads); // neither started over
    });
  },
);

describe('the handlers refuse a store without the revision', () => {
  it('names what is missing', () => {
    expect(() =>
      kit.createInvoiceHandlers({
        erased: false,
        stripe: { invoices: { retrieve: () => Promise.reject(new Error('no')) } },
        invoices: { apply: () => Promise.resolve('written') } as never,
      }),
    ).toThrow('invoices must provide revision and apply');
    const stripe = {
      charges: { retrieve: () => Promise.reject(new Error('no')) },
      disputes: { retrieve: () => Promise.reject(new Error('no')) },
      paymentIntents: { retrieve: () => Promise.reject(new Error('no')) },
    };
    const good = kit.createFirestorePaymentFlagStore(createFakePaymentDb());
    const old = { applyFlags: () => Promise.resolve('written') } as never;
    expect(() => kit.createFlagHandlers({ erased: false, stripe, flags: old })).toThrow(
      'flags must provide revision and applyFlags',
    );
    expect(() =>
      kit.createFlagHandlers({ erased: false, stripe, flags: good, invoiceFlags: old }),
    ).toThrow('invoiceFlags must provide revision and applyFlags');
  });
});
