import type { WebhookEvent } from '../src/webhook/handler.js';
import { describe, expect, it } from 'vitest';
import { createCustomerRecordHandlers } from '../src/customers/handlers.js';
import { createFirestoreEntitlementStore } from '../src/entitlements/firestore-entitlement-store.js';
import { createEntitlementHandlers } from '../src/entitlements/handlers.js';
import { createInvoiceHandlers } from '../src/invoices/handlers.js';
import { createPaymentHandlers } from '../src/payments/handlers.js';
import { createSessionHandlers } from '../src/payments/session-handlers.js';
import { isErasableUserId, isUserId } from '../src/user-id.js';
import { BAD, ERASABLE_ONLY, GOOD } from './support/user-ids.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';

const asEvent = (type: string, object: Record<string, unknown>): WebhookEvent =>
  ({ id: 'evt_test_1', type, data: { object } }) as unknown as WebhookEvent;
const skippedNoUser = (result: unknown): boolean =>
  typeof result === 'object' &&
  result !== null &&
  (result as { skipped?: string }).skipped === 'no_user_id';
const ok = () => Promise.resolve('written');

/** For each part of the kit that takes a user id: does it accept this id? */
const PARTS: Record<string, (uid: string) => Promise<boolean>> = {
  async 'entitlement store'(uid) {
    const store = createFirestoreEntitlementStore(createFakePaymentDb());
    try {
      await store.apply(
        uid,
        { customerId: 'cus_test_1', features: [], truncated: false, observedAt: 1 },
        'absent',
      );
      return true;
    } catch {
      return false;
    }
  },
  async 'payment handler'(uid) {
    const handlers = createPaymentHandlers({
      erased: false,
      stripe: {
        paymentIntents: {
          retrieve: () =>
            Promise.resolve({
              id: 'pi_test_1',
              status: 'succeeded',
              amount: 100,
              currency: 'gbp',
              livemode: false,
              created: 1,
              metadata: { firebaseUid: uid },
            }),
        },
      } as never,
      payments: { revision: () => Promise.resolve('absent'), apply: ok } as never,
    });
    return !skippedNoUser(
      await handlers['payment_intent.succeeded']?.(
        asEvent('payment_intent.succeeded', { id: 'pi_test_1' }),
      ),
    );
  },
  async 'session handler'(uid) {
    const handlers = createSessionHandlers({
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
                metadata: { firebaseUid: uid },
              }),
          },
        },
      },
      sessions: { revision: () => Promise.resolve('absent'), apply: ok } as never,
    });
    return !skippedNoUser(
      await handlers['checkout.session.expired']?.(
        asEvent('checkout.session.expired', { id: 'cs_test_1' }),
      ),
    );
  },
  async 'invoice handler'(uid) {
    const handlers = createInvoiceHandlers({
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
              subscription_metadata: { firebaseUid: uid },
            }),
        },
      } as never,
      invoices: { revision: () => Promise.resolve('absent'), apply: ok } as never,
    });
    return !skippedNoUser(
      await handlers['invoice.paid']?.(asEvent('invoice.paid', { id: 'in_test_1' })),
    );
  },
  async 'entitlement handler'(uid) {
    const handlers = createEntitlementHandlers({
      erased: false,
      stripe: {
        customers: {
          retrieve: () =>
            Promise.resolve({ id: 'cus_test_1', livemode: false, metadata: { firebaseUid: uid } }),
        },
        entitlements: { listActive: () => Promise.resolve({ lookupKeys: [], truncated: false }) },
      },
      entitlements: { revision: ok, apply: ok, clearCustomer: ok } as never,
    });
    const type = 'entitlements.active_entitlement_summary.updated';
    return !skippedNoUser(await handlers[type]?.(asEvent(type, { customer: 'cus_test_1' })));
  },
  async 'customer record handler'(uid) {
    const handlers = createCustomerRecordHandlers({
      erased: false,
      stripe: {
        customers: {
          retrieve: () =>
            Promise.resolve({
              id: 'cus_test_1',
              livemode: false,
              metadata: { firebaseUid: uid },
              created: 1,
            }),
        },
      },
      customers: {
        revision: () => Promise.resolve('absent'),
        apply: ok,
        markDeleted: ok,
        applyTaxIds: ok,
      } as never,
    });
    return !skippedNoUser(
      await handlers['customer.updated']?.(asEvent('customer.updated', { id: 'cus_test_1' })),
    );
  },
};

describe('the user id rule', () => {
  it('is one rule: 1 to 128 characters, no control or invisible character, no "/", never "." or "..", never __name__', () => {
    for (const id of GOOD) expect(isUserId(id), JSON.stringify(id)).toBe(true);
    for (const id of BAD) expect(isUserId(id), JSON.stringify(id)).toBe(false);
    for (const value of [undefined, null, 1, {}, [], ['a']]) expect(isUserId(value)).toBe(false);
  });

  it('asks less of an id that is only to be erased: the shape, and nothing about document ids', () => {
    for (const id of [...GOOD, ...ERASABLE_ONLY]) {
      expect(isErasableUserId(id), JSON.stringify(id)).toBe(true);
    }
    for (const id of BAD.filter((b) => !ERASABLE_ONLY.includes(b))) {
      expect(isErasableUserId(id), JSON.stringify(id)).toBe(false);
    }
    for (const value of [undefined, null, 1, {}, [], ['a']])
      expect(isErasableUserId(value)).toBe(false);
  });
});

describe('the webhook handlers and the stores give the same answer for a user id', () => {
  for (const [name, accepts] of Object.entries(PARTS)) {
    it(`${name}: accepts what the rule accepts and refuses what it refuses`, async () => {
      for (const id of GOOD)
        expect(await accepts(id), `${name} with ${JSON.stringify(id.slice(0, 20))}`).toBe(true);
      for (const id of BAD)
        expect(await accepts(id), `${name} with ${JSON.stringify(id.slice(0, 20))}`).toBe(false);
    });
  }
});
