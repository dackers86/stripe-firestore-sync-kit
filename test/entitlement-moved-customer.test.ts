import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createEntitlementHandlers } from '../src/entitlements/handlers.js';
import { createFirestoreEntitlementStore } from '../src/entitlements/firestore-entitlement-store.js';
import type { CustomerObject, EntitlementStore } from '../src/entitlements/types.js';
import type { WebhookEvent } from '../src/webhook/handler.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';

const TYPE = 'entitlements.active_entitlement_summary.updated';
const event = { id: 'evt_test_1', type: TYPE, data: { object: { customer: 'cus_test_1' } } };

function setup(wrap: (store: EntitlementStore) => EntitlementStore = (store) => store) {
  const db = createFakePaymentDb();
  const store = createFirestoreEntitlementStore(db);
  const owner = { uid: 'user_1' as string | undefined };
  const features = { keys: ['export', 'sso'] };
  const hooks = { duringList: undefined as (() => Promise<void>) | undefined };
  const handlers = createEntitlementHandlers({
    erased: false,
    now: () => 5_000,
    entitlements: wrap(store),
    stripe: {
      customers: {
        retrieve: (id) =>
          Promise.resolve({
            id,
            livemode: false,
            metadata: owner.uid === undefined ? {} : { firebaseUid: owner.uid },
          } as CustomerObject),
      },
      entitlements: {
        async listActive() {
          await hooks.duringList?.();
          return { lookupKeys: features.keys, truncated: false };
        },
      },
    },
  });
  const run = () => handlers[TYPE]?.(event as unknown as WebhookEvent);
  return { db, store, owner, features, hooks, run };
}

describe('entitlements of a customer that passes to another user', () => {
  it('empties the earlier user record when the new user record is written', async () => {
    const t = setup();
    await t.run();
    expect(t.db.docs.get('stripeEntitlements/user_1')?.['features']).toEqual(['export', 'sso']);
    t.owner.uid = 'user_2';
    await t.run();
    expect(t.db.docs.get('stripeEntitlements/user_2')).toMatchObject({
      customerId: 'cus_test_1',
      features: ['export', 'sso'],
    });
    expect(t.db.docs.get('stripeEntitlements/user_1')).toMatchObject({
      features: [],
      customerMoved: true,
    });
  });

  it('does not empty a record that was written after it was read', async () => {
    const t = setup();
    await t.run();
    t.owner.uid = 'user_2';
    // while the new user's list is fetched, the customer passes back and the earlier user's record is written again
    t.hooks.duringList = async () => {
      t.hooks.duringList = undefined;
      const revision = await t.store.revision('user_1');
      await t.store.apply(
        'user_1',
        { customerId: 'cus_test_1', features: ['export'], truncated: false, observedAt: 6_000 },
        revision,
      );
    };
    await t.run();
    expect(t.db.docs.get('stripeEntitlements/user_1')).toMatchObject({ features: ['export'] });
    expect(t.db.docs.get('stripeEntitlements/user_1')?.['customerMoved']).toBeUndefined();
  });

  it('does not empty anything when the customer names the earlier user again by the time the record is written', async () => {
    const t = setup();
    await t.run();
    t.owner.uid = 'user_2';
    t.hooks.duringList = () => {
      t.hooks.duringList = undefined;
      return Promise.resolve();
    };
    const retrieve = t.db.docs; // keep the read-only reference alive for the assertion below
    let reads = 0;
    const handlers = createEntitlementHandlers({
      erased: false,
      now: () => 5_000,
      entitlements: t.store,
      stripe: {
        customers: {
          retrieve: (id) => {
            reads += 1;
            // the first read names user_2, the look afterwards names user_1 again
            return Promise.resolve({
              id,
              livemode: false,
              metadata: { firebaseUid: reads === 1 ? 'user_2' : 'user_1' },
            } as CustomerObject);
          },
        },
        entitlements: {
          listActive: () => Promise.resolve({ lookupKeys: ['sso'], truncated: false }),
        },
      },
    });
    await handlers[TYPE]?.(event as unknown as WebhookEvent);
    // the delivery starts over, reads user_1 and writes the list it fetched again; nothing is emptied
    expect(retrieve.get('stripeEntitlements/user_1')?.['features']).toEqual(['sso']);
    expect(retrieve.get('stripeEntitlements/user_1')?.['customerMoved']).toBeUndefined();
  });

  it('does not leave features on the earlier user when the customer moves during the first delivery', async () => {
    const t = setup();
    // the delivery read the customer as user_1; while its list is fetched, the customer passes to user_2 and nothing is stored yet
    t.hooks.duringList = () => {
      t.hooks.duringList = undefined;
      t.owner.uid = 'user_2';
      return Promise.resolve();
    };
    await t.run();
    expect(t.db.docs.get('stripeEntitlements/user_2')).toMatchObject({
      customerId: 'cus_test_1',
      features: ['export', 'sso'],
    });
    const earlier = t.db.docs.get('stripeEntitlements/user_1');
    expect(earlier === undefined || (earlier['features'] as string[]).length === 0).toBe(true);
  });

  it('fails the delivery when the customer keeps passing between users', async () => {
    const t = setup();
    let list = 0;
    t.hooks.duringList = () => {
      list += 1;
      t.owner.uid = list % 2 === 1 ? 'user_2' : 'user_1';
      return Promise.resolve();
    };
    await expect(t.run()).rejects.toThrow();
  });

  it('lets the earlier user have the customer back: the mark is lifted by the next write', async () => {
    const t = setup();
    await t.run();
    t.owner.uid = 'user_2';
    await t.run();
    t.owner.uid = 'user_1';
    await t.run();
    expect(t.db.docs.get('stripeEntitlements/user_1')).toMatchObject({
      features: ['export', 'sso'],
      customerMoved: false,
    });
    expect(t.db.docs.get('stripeEntitlements/user_2')).toMatchObject({
      features: [],
      customerMoved: true,
    });
  });

  it('leaves the records alone when the customer keeps its user, and repeats safely', async () => {
    const t = setup();
    await t.run();
    await t.run();
    expect(t.db.docs.get('stripeEntitlements/user_1')?.['features']).toEqual(['export', 'sso']);
    t.owner.uid = 'user_2';
    await t.run();
    await t.run();
    expect(t.db.docs.get('stripeEntitlements/user_2')?.['features']).toEqual(['export', 'sso']);
    expect(t.db.docs.get('stripeEntitlements/user_1')?.['features']).toEqual([]);
  });

  it('keeps working with a store that has neither new method', async () => {
    const t = setup((store) => ({
      revision: (uid) => store.revision(uid),
      apply: (uid, state, expected) => store.apply(uid, state, expected),
      clearCustomer: (id, at) => store.clearCustomer(id, at),
    }));
    await t.run();
    t.owner.uid = 'user_2';
    await t.run();
    expect(t.db.docs.get('stripeEntitlements/user_2')?.['features']).toEqual(['export', 'sso']);
    expect(t.db.docs.get('stripeEntitlements/user_1')?.['features']).toEqual(['export', 'sso']);
  });

  it('still empties every record on a deleted customer, a moved one included', async () => {
    const t = setup();
    await t.run();
    t.owner.uid = 'user_2';
    await t.run();
    expect(await t.store.clearCustomer('cus_test_1', 7_000)).toBe(2);
    expect(t.db.docs.get('stripeEntitlements/user_2')?.['features']).toEqual([]);
  });
});

describe('the repair steps of the installation guide', () => {
  const guide = readFileSync(new URL('../docs/installation-guide.md', import.meta.url), 'utf8');
  const paragraph = guide.slice(
    guide.indexOf('**Other documents that still name the wrong user.**'),
  );

  it('name the entitlements, invoice and payment documents', () => {
    for (const name of ['stripeEntitlements', 'stripeInvoices', 'stripePayments']) {
      expect(paragraph.slice(0, 2500)).toContain(name);
    }
  });

  it('do not call the entitlements document readable by a client, which the rules deny', () => {
    const text = paragraph.slice(0, paragraph.indexOf('- **Entitlements**'));
    expect(text).toContain('invoice and payment documents');
    expect(text).not.toMatch(/entitlements,? invoice/);
    expect(guide).toContain('The collections `stripeCheckoutSessions`, `stripeEntitlements`');
  });
});
