import { describe, expect, it, vi } from 'vitest';
import { createCustomerRecordHandlers } from '../src/customers/handlers.js';
import { createEntitlementHandlers } from '../src/entitlements/handlers.js';
import { createMemoryErasedStore } from '../src/erasure/erased-memory-store.js';
import type { ErasedUserStore } from '../src/erasure/erased-types.js';
import { createInvoiceHandlers } from '../src/invoices/handlers.js';
import { createFlagHandlers } from '../src/payments/flag-handlers.js';
import { createPaymentHandlers } from '../src/payments/handlers.js';
import { createSessionHandlers } from '../src/payments/session-handlers.js';
import { createMemorySubscriptionStore } from '../src/subscriptions/memory-store.js';
import { createSubscriptionHandlers } from '../src/subscriptions/sync.js';
import type { SubscriptionSnapshot } from '../src/subscriptions/types.js';
import type { EventHandler, WebhookEvent } from '../src/webhook/handler.js';

const UID = 'user_1';
const event = (type: string, object: Record<string, unknown>): WebhookEvent =>
  ({ id: 'evt_test_1', type, data: { object } }) as unknown as WebhookEvent;
const applied = () => vi.fn(() => Promise.resolve('written'));

/** One late event for each kind of record the kit keeps, wired to a spy store, so a test can see whether anything was written. */
function lateEvents(erased?: ErasedUserStore) {
  const withErased = erased === undefined ? {} : { erased };
  const payments = applied();
  const invoices = applied();
  const sessions = applied();
  const customers = applied();
  const entitlements = applied();
  const applyFlags = vi.fn(() => Promise.resolve('missing'));
  const subs = createMemorySubscriptionStore();
  const snapshot: SubscriptionSnapshot = {
    id: 'sub_test_1',
    customerId: 'cus_test_1',
    uid: UID,
    status: 'active',
    priceIds: ['price_test_1'],
    currentPeriodEnd: 1_800_000_000,
    cancelAtPeriodEnd: false,
    livemode: false,
  };
  const intent = {
    id: 'pi_test_1',
    status: 'succeeded',
    amount: 100,
    currency: 'gbp',
    livemode: false,
    created: Math.floor(Date.now() / 1000),
    metadata: { firebaseUid: UID },
  };
  const paymentHandlers = createPaymentHandlers({
    erased: false,
    stripe: { paymentIntents: { retrieve: () => Promise.resolve(intent) } } as never,
    payments: { revision: () => Promise.resolve('absent'), apply: payments } as never,
    ...withErased,
  });
  const invoiceHandlers = createInvoiceHandlers({
    erased: false,
    stripe: {
      invoices: {
        retrieve: () =>
          Promise.resolve({
            id: 'in_test_1',
            status: 'paid',
            amount_due: 1,
            amount_paid: 1,
            currency: 'gbp',
            livemode: false,
            created: 1,
            subscription_metadata: { firebaseUid: UID },
          }),
      },
    } as never,
    invoices: { revision: () => Promise.resolve('absent'), apply: invoices } as never,
    ...withErased,
  });
  const sessionHandlers = createSessionHandlers({
    erased: false,
    stripe: {
      checkout: {
        sessions: {
          retrieve: () =>
            Promise.resolve({
              id: 'cs_test_1',
              status: 'expired',
              mode: 'payment',
              livemode: false,
              created: 1,
              expires_at: 2,
              metadata: { firebaseUid: UID },
            }),
        },
      },
    },
    sessions: { revision: () => Promise.resolve('absent'), apply: sessions } as never,
    ...withErased,
  });
  const customerHandlers = createCustomerRecordHandlers({
    erased: false,
    stripe: {
      customers: {
        retrieve: () =>
          Promise.resolve({
            id: 'cus_test_1',
            livemode: false,
            metadata: { firebaseUid: UID },
            created: 1,
          }),
      },
    },
    customers: {
      revision: () => Promise.resolve('absent'),
      apply: customers,
      markDeleted: applied(),
      applyTaxIds: applied(),
    } as never,
    ...withErased,
  });
  const entitlementHandlers = createEntitlementHandlers({
    erased: false,
    stripe: {
      customers: {
        retrieve: () =>
          Promise.resolve({ id: 'cus_test_1', livemode: false, metadata: { firebaseUid: UID } }),
      },
      entitlements: { listActive: () => Promise.resolve({ lookupKeys: [], truncated: false }) },
    },
    entitlements: {
      revision: () => Promise.resolve('absent'),
      apply: entitlements,
      clearCustomer: applied(),
    } as never,
    ...withErased,
  });
  const flagHandlers = createFlagHandlers({
    erased: false,
    stripe: {
      charges: {
        retrieve: () =>
          Promise.resolve({
            id: 'ch_test_1',
            livemode: false,
            payment_intent: 'pi_test_1',
            refunded: true,
            amount_refunded: 1,
            amount: 1,
          }),
      },
      disputes: { retrieve: () => Promise.resolve({}) },
      paymentIntents: { retrieve: () => Promise.resolve(intent) },
    } as never,
    flags: {
      revision: () => Promise.resolve({ refund: 'absent', dispute: 'absent' }),
      applyFlags,
    } as never,
    ...withErased,
  });
  const subscriptionHandlers = createSubscriptionHandlers({
    erased: false,
    source: { retrieve: () => Promise.resolve(snapshot) },
    store: subs,
    ...withErased,
  });
  const cases: [string, EventHandler | undefined, WebhookEvent, () => number][] = [
    [
      'payment',
      paymentHandlers['payment_intent.succeeded'],
      event('payment_intent.succeeded', { id: 'pi_test_1' }),
      () => payments.mock.calls.length,
    ],
    [
      'invoice',
      invoiceHandlers['invoice.paid'],
      event('invoice.paid', { id: 'in_test_1' }),
      () => invoices.mock.calls.length,
    ],
    [
      'expired session',
      sessionHandlers['checkout.session.expired'],
      event('checkout.session.expired', { id: 'cs_test_1' }),
      () => sessions.mock.calls.length,
    ],
    [
      'customer record',
      customerHandlers['customer.updated'],
      event('customer.updated', { id: 'cus_test_1' }),
      () => customers.mock.calls.length,
    ],
    [
      'entitlement summary',
      entitlementHandlers['entitlements.active_entitlement_summary.updated'],
      event('entitlements.active_entitlement_summary.updated', { customer: 'cus_test_1' }),
      () => entitlements.mock.calls.length,
    ],
    [
      'subscription',
      subscriptionHandlers['customer.subscription.updated'],
      event('customer.subscription.updated', { id: 'sub_test_1' }),
      () => subs.size(),
    ],
    [
      'refund flag',
      flagHandlers['charge.refunded'],
      event('charge.refunded', { id: 'ch_test_1' }),
      () => 0,
    ],
  ];
  return cases;
}

describe('a late event for an erased user writes nothing and is skipped with a named reason', () => {
  it('skips every kind of event with user_erased, and writes no record', async () => {
    const erased = createMemoryErasedStore();
    await erased.mark(UID);
    for (const [name, handler, e, writes] of lateEvents(erased)) {
      expect(await handler?.(e), name).toEqual({ skipped: 'user_erased' });
      expect(writes(), name).toBe(0);
    }
  });

  it('writes as before for a user who was not erased, and for a handler given no marker store', async () => {
    const erased = createMemoryErasedStore();
    await erased.mark('someone_else');
    for (const list of [lateEvents(erased), lateEvents()]) {
      for (const [name, handler, e, writes] of list) {
        if (name === 'refund flag') continue; // it writes through the payment document, covered below
        expect(await handler?.(e), name).toBeUndefined();
        expect(writes(), name).toBe(1);
      }
    }
  });

  it('does not retry a refund flag for an erased user for ever: it is skipped, where it would throw for a user who was not erased', async () => {
    const erased = createMemoryErasedStore();
    const flag = (list: ReturnType<typeof lateEvents>) =>
      list.find(([name]) => name === 'refund flag');
    const open = flag(lateEvents(erased));
    await expect(open?.[1]?.(open[2])).rejects.toThrow('no document yet');
    await erased.mark(UID);
    const closed = flag(lateEvents(erased));
    expect(await closed?.[1]?.(closed[2])).toEqual({ skipped: 'user_erased' });
  });

  it('is retried, not recorded, when the marker store cannot be read', async () => {
    const broken: ErasedUserStore = {
      isErased: () => Promise.reject(new Error('store down')),
      mark: () => Promise.resolve(),
      clear: () => Promise.resolve(),
    };
    for (const [name, handler, e] of lateEvents(broken)) {
      await expect(handler?.(e), name).rejects.toThrow('store down');
    }
  });

  it('writes again once the mark is cleared, for a new user with a reused id', async () => {
    const erased = createMemoryErasedStore();
    await erased.mark(UID);
    await erased.clear(UID);
    const [, handler, e, writes] = lateEvents(erased)[0] ?? [];
    expect(await handler?.(e as WebhookEvent)).toBeUndefined();
    expect(writes?.()).toBe(1);
  });
});
