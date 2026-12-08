import { describe, expect, it } from 'vitest';
import { createFirestoreEntitlementStore } from '../src/entitlements/firestore-entitlement-store.js';
import { createEntitlementHandlers } from '../src/entitlements/handlers.js';
import type { CustomerObject, EntitlementsStripeClient } from '../src/entitlements/types.js';
import type { WebhookEvent } from '../src/webhook/handler.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';

const SUMMARY = 'entitlements.active_entitlement_summary.updated';
const DOC = 'stripeEntitlements/user_1';
const CUSTOMER = 'cus_test_1';

const alive: CustomerObject = {
  id: CUSTOMER,
  livemode: false,
  metadata: { firebaseUid: 'user_1' },
};
// a deleted customer carries no metadata and no livemode
const deleted = { id: CUSTOMER, deleted: true, metadata: null } as unknown as CustomerObject;

function setup() {
  const stripe = {
    customer: alive as CustomerObject | Error,
    /** Called after the entitlements are listed: a test deletes the customer here. */
    listed: (): void => undefined,
  };
  const client: EntitlementsStripeClient = {
    customers: {
      retrieve: () =>
        stripe.customer instanceof Error
          ? Promise.reject(stripe.customer)
          : Promise.resolve(stripe.customer),
    },
    entitlements: {
      listActive: () => {
        stripe.listed();
        return Promise.resolve({ lookupKeys: ['export', 'sso'], truncated: false });
      },
    },
  };
  const db = createFakePaymentDb();
  const store = createFirestoreEntitlementStore(db);
  const clock = { ms: 1000 };
  const handlers = createEntitlementHandlers({
    erased: false,
    stripe: client,
    entitlements: store,
    now: () => (clock.ms += 1),
  });
  const send = (type: string, object: object) =>
    handlers[type]?.({
      id: 'evt_1',
      type,
      livemode: false,
      data: { object },
    } satisfies WebhookEvent);
  const summary = () => send(SUMMARY, { customer: CUSTOMER });
  const removal = (id: string = CUSTOMER) => send('customer.deleted', { id, deleted: true });
  const features = (path = DOC) => db.docs.get(path)?.['features'];
  return { stripe, db, store, handlers, summary, removal, features };
}

describe.each([
  ['customer.deleted', 'removal'],
  ['a summary event', 'summary'],
] as const)('a deleted customer, told by %s', (_name, event) => {
  it('has its stored features emptied and its record marked', async () => {
    const t = setup();
    await t.summary();
    expect(t.features()).toEqual(['export', 'sso']);
    t.stripe.customer = deleted;
    expect(await t[event]()).toBeUndefined();
    expect(t.db.docs.get(DOC)).toMatchObject({
      customerId: CUSTOMER,
      features: [],
      truncated: false,
      customerDeleted: true,
    });
  });

  it('leaves the records of other customers, also a newer customer of the same user', async () => {
    const t = setup();
    t.db.docs.set('stripeEntitlements/user_2', { customerId: 'cus_other', features: ['pro'] });
    t.db.docs.set(DOC, { customerId: 'cus_newer', features: ['pro'], observedAt: 1 });
    t.stripe.customer = deleted;
    expect(await t[event]()).toEqual({ skipped: 'customer_deleted' });
    expect(t.features()).toEqual(['pro']);
    expect(t.features('stripeEntitlements/user_2')).toEqual(['pro']);
  });

  it('creates no record, and a repeat is harmless', async () => {
    const t = setup();
    t.stripe.customer = deleted;
    expect(await t[event]()).toEqual({ skipped: 'customer_deleted' });
    expect(t.db.docs.size).toBe(0);
    t.stripe.customer = alive;
    await t.summary();
    t.stripe.customer = deleted;
    await t[event]();
    await t[event]();
    expect(t.features()).toEqual([]);
  });

  it('empties every record that names the customer', async () => {
    const t = setup();
    t.db.docs.set(DOC, { customerId: CUSTOMER, features: ['a'] });
    t.db.docs.set('stripeEntitlements/user_2', { customerId: CUSTOMER, features: ['b'] });
    t.stripe.customer = deleted;
    await t[event]();
    expect([t.features(), t.features('stripeEntitlements/user_2')]).toEqual([[], []]);
  });

  /** Records that all name the customer, each with a feature. */
  const many = (t: ReturnType<typeof setup>, count: number) => {
    for (let i = 0; i < count; i += 1) {
      const path = `stripeEntitlements/user_${String(i)}`;
      t.db.docs.set(path, { customerId: CUSTOMER, features: ['a'] });
    }
    t.stripe.customer = deleted;
  };
  const stillGranting = (t: ReturnType<typeof setup>) =>
    [...t.db.docs.values()].filter((doc) => (doc['features'] as unknown[]).length > 0).length;

  it.each([101, 250, 10_000])('empties all of %i records of the customer', async (count) => {
    const t = setup();
    many(t, count);
    expect(await t[event]()).toBeUndefined();
    expect(stillGranting(t)).toBe(0);
    expect(await t.store.clearCustomer(CUSTOMER, 1)).toBe(count);
  });

  it('fails when a write fails part of the way, and the retry empties the rest', async () => {
    const t = setup();
    many(t, 250);
    const run = t.db.runTransaction.bind(t.db);
    let writes = 0;
    t.db.runTransaction = (update) => {
      writes += 1;
      return writes === 150 ? Promise.reject(new Error('store down')) : run(update);
    };
    await expect(Promise.resolve(t[event]())).rejects.toThrow('store down');
    expect(stillGranting(t)).toBeGreaterThan(0);
    expect(await t[event]()).toBeUndefined();
    expect(stillGranting(t)).toBe(0);
  });

  it('fails, never reporting success, past the bound; what it read is emptied all the same', async () => {
    const t = setup();
    many(t, 10_001);
    for (let delivery = 0; delivery < 2; delivery += 1) {
      await expect(Promise.resolve(t[event]())).rejects.toThrow('too many records');
      expect(stillGranting(t)).toBe(1);
    }
  });

  it('is retried when the read or the write fails', async () => {
    const t = setup();
    await t.summary();
    t.stripe.customer = new Error('down');
    await expect(t[event]()).rejects.toThrow('down');
    t.stripe.customer = deleted;
    t.db.failNextCommit = new Error('store down');
    await expect(t[event]()).rejects.toThrow('store down');
    await t[event]();
    expect(t.features()).toEqual([]);
  });
});

describe('late and crossing deliveries', () => {
  it('a state fetched before the deletion never brings the features back, whatever its time says', async () => {
    const t = setup();
    await t.summary();
    t.stripe.customer = deleted;
    await t.removal();
    for (const observedAt of [0, Number.MAX_SAFE_INTEGER]) {
      const late = { customerId: CUSTOMER, features: ['export'], truncated: false, observedAt };
      expect(await t.store.apply('user_1', late, await t.store.revision('user_1'))).toBe('stale');
      expect(t.features()).toEqual([]);
    }
  });

  it('a newer customer of the same user writes again, and the mark is lifted', async () => {
    const t = setup();
    await t.summary();
    t.stripe.customer = deleted;
    await t.removal();
    const next = { customerId: 'cus_newer', features: ['pro'], truncated: false, observedAt: 9e12 };
    expect(await t.store.apply('user_1', next, await t.store.revision('user_1'))).toBe('written');
    expect(t.db.docs.get(DOC)).toMatchObject({ features: ['pro'], customerDeleted: false });
  });

  it('a customer deleted while its features were being fetched is emptied in the same delivery', async () => {
    const t = setup();
    // deleted after the customer and the list were read: the removal event may already have run and found no record
    t.stripe.listed = () => {
      t.stripe.customer = deleted;
    };
    await t.summary();
    expect(t.features()).toEqual([]);
    expect(t.db.docs.get(DOC)?.['customerDeleted']).toBe(true);
  });

  it('answers a failure, to be delivered again, when that second look fails', async () => {
    const t = setup();
    t.stripe.listed = () => {
      t.stripe.customer = new Error('down');
    };
    await expect(t.summary()).rejects.toThrow('down');
  });
});

describe('customer.deleted', () => {
  it('trusts Stripe over the event body: a customer that is not deleted is left as it is', async () => {
    const t = setup();
    await t.summary();
    expect(await t.removal()).toEqual({ skipped: 'customer_not_deleted' });
    expect(t.features()).toEqual(['export', 'sso']);
  });

  it('empties the record when Stripe no longer has the customer at all', async () => {
    const t = setup();
    await t.summary();
    t.stripe.customer = Object.assign(new Error('gone'), {
      type: 'StripeInvalidRequestError',
      code: 'resource_missing',
      statusCode: 404,
    });
    await t.removal();
    expect(t.features()).toEqual([]);
  });

  it('skips a body without a customer id and an answer for another customer', async () => {
    const t = setup();
    expect(await t.removal('in_1')).toEqual({ skipped: 'no_customer_id' });
    t.stripe.customer = { ...deleted, id: 'cus_else' };
    expect(await t.removal()).toEqual({ skipped: 'object_mismatch' });
  });

  it('needs a store that can clear a customer', () => {
    expect(() =>
      createEntitlementHandlers({
        erased: false,
        stripe: {
          customers: { retrieve: () => Promise.resolve(alive) },
          entitlements: { listActive: () => Promise.reject(new Error()) },
        },
        entitlements: { apply: () => Promise.resolve('written') } as never,
      }),
    ).toThrow('clearCustomer');
  });
});
