import { describe, expect, it } from 'vitest';
import * as kit from '../src/index.js';
import { createFakeBillingStripe } from './support/fake-billing-stripe.js';
import { createFakeErasureDb } from './support/fake-erasure-db.js';
import { event, setup, snap } from './support/unlinked-setup.js';

const noop = (): never => {
  throw new Error('no call expected');
};

/** Each part that writes records for a user from Stripe data, built from usable parts and whatever `erased` is given. */
const PARTS: Record<string, (over: object) => unknown> = {
  createPaymentHandlers: (over) =>
    kit.createPaymentHandlers({
      stripe: { paymentIntents: { retrieve: noop } },
      payments: { revision: () => Promise.resolve('absent'), apply: noop },
      ...over,
    } as never),
  createInvoiceHandlers: (over) =>
    kit.createInvoiceHandlers({
      stripe: { invoices: { retrieve: noop } },
      invoices: { revision: () => Promise.resolve('absent'), apply: noop },
      ...over,
    } as never),
  createSessionHandlers: (over) =>
    kit.createSessionHandlers({
      stripe: { checkout: { sessions: { retrieve: noop } } },
      sessions: { revision: () => Promise.resolve('absent'), apply: noop },
      ...over,
    } as never),
  createCustomerRecordHandlers: (over) =>
    kit.createCustomerRecordHandlers({
      stripe: { customers: { retrieve: noop }, taxIds: { list: noop } },
      customers: { revision: noop, apply: noop, markDeleted: noop, applyTaxIds: noop },
      ...over,
    } as never),
  createEntitlementHandlers: (over) =>
    kit.createEntitlementHandlers({
      stripe: { customers: { retrieve: noop }, entitlements: { listActive: noop } },
      entitlements: { revision: noop, apply: noop, clearCustomer: noop },
      ...over,
    } as never),
  createFlagHandlers: (over) =>
    kit.createFlagHandlers({
      stripe: {
        charges: { retrieve: noop },
        disputes: { retrieve: noop },
        paymentIntents: { retrieve: noop },
        refunds: { retrieve: noop },
        invoicePayments: { list: noop },
        invoices: { retrieve: noop },
      },
      flags: {
        revision: () => Promise.resolve({ refund: 'absent', dispute: 'absent' }),
        applyFlags: noop,
      },
      invoiceFlags: {
        revision: () => Promise.resolve({ refund: 'absent', dispute: 'absent' }),
        applyFlags: noop,
      },
      ...over,
    } as never),
  createSubscriptionHandlers: (over) =>
    kit.createSubscriptionHandlers({
      source: { retrieve: noop },
      store: { revision: noop, upsert: noop },
      ...over,
    } as never),
  createUnlinkedAttachHandlers: (over) =>
    kit.createUnlinkedAttachHandlers({ ...setup().options, erased: undefined, ...over } as never),
  createUserErasure: (over) =>
    kit.createUserErasure({
      db: createFakeErasureDb(),
      store: kit.createMemoryCustomerStore(),
      stripe: createFakeBillingStripe().client,
      ...over,
    } as never),
};

describe('the erased-user store cannot be left out by mistake', () => {
  it.each(Object.keys(PARTS))('%s throws without `erased`, and takes a store or false', (name) => {
    const build = PARTS[name] as (over: object) => unknown;
    for (const over of [{}, { erased: undefined }, { erased: true }, { erased: {} }]) {
      expect(() => build(over), JSON.stringify(over)).toThrow(/erased/);
    }
    expect(() => build({ erased: kit.createMemoryErasedStore() })).not.toThrow();
    expect(() => build({ erased: false })).not.toThrow();
  });
});

describe('an event that arrives while a user is being erased', () => {
  /** Erases a user while the cancellation delivers its own event to the subscription handlers, as a webhook can. */
  async function eraseWithEventInFlight(wired: boolean) {
    const erased = kit.createMemoryErasedStore();
    const billing = createFakeBillingStripe();
    billing.add('subscription', 'sub_test_1', 'cus_test_1', 'active');
    const store = kit.createMemoryCustomerStore();
    await store.putIfAbsent('user_1', 'cus_test_1');
    const subscriptions = kit.createMemorySubscriptionStore();
    const upserts: string[] = [];
    const handlers = kit.createSubscriptionHandlers({
      erased: wired ? erased : false,
      source: { retrieve: () => Promise.resolve(snap({ uid: 'user_1', status: 'canceled' })) },
      store: {
        ...subscriptions,
        upsert: (state, at, expected) => {
          upserts.push(state.id);
          return subscriptions.upsert(state, at, expected);
        },
      },
    });
    const answers: unknown[] = [];
    const erase = kit.createUserErasure({
      db: createFakeErasureDb(),
      store,
      erased,
      stripe: {
        ...billing.client,
        subscriptions: {
          list: (input) => billing.client.subscriptions.list(input),
          cancel: async (id) => {
            const done = await billing.client.subscriptions.cancel(id);
            const handle = handlers['customer.subscription.deleted'];
            answers.push(await handle(event('customer.subscription.deleted', { id })));
            return done;
          },
        },
      },
    });
    await erase({ data: { uid: 'user_1' } });
    return { answers, upserts };
  }

  it('writes nothing when the handlers have the store of the erasure', async () => {
    const t = await eraseWithEventInFlight(true);
    expect(t.upserts).toEqual([]);
    expect(t.answers).toContainEqual({ skipped: 'user_erased' });
  });

  it('writes the record again when the handlers were given false: the choice is the app’s', async () => {
    const t = await eraseWithEventInFlight(false);
    expect(t.upserts).toContain('sub_test_1');
  });
});
