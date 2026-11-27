import { describe, expect, it } from 'vitest';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createFirestoreCustomerStore } from '../src/checkout/firestore-customer-store.js';
import {
  createCustomerOnUserCreated,
  createCustomerOnUserDeleted,
  type AuthCustomerLogEntry,
} from '../src/index.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';
import { createFakeStripe } from './support/fake-stripe.js';
import { createFakeBillingStripe } from './support/fake-billing-stripe.js';

/** A fake Auth user-deleted event of the shape the Identity trigger hands over: an event id and the deleted user's record. */
const deleted = (uid: string, over: Record<string, unknown> = {}) => ({
  id: 'evt-auth-del-1',
  data: { uid, email: 'person@example.test', displayName: 'A Person', ...over },
});

describe.each(['memory', 'firestore'] as const)(
  'the Auth user-deleted handler with the %s store',
  (kind) => {
    function setup() {
      const db = createFakePaymentDb();
      const store =
        kind === 'memory' ? createMemoryCustomerStore() : createFirestoreCustomerStore(db);
      const logs: AuthCustomerLogEntry[] = [];
      const onDeleted = createCustomerOnUserDeleted({
        store,
        stripe: createFakeBillingStripe().client,
        log: (e) => logs.push(e),
      });
      return { db, store, logs, onDeleted };
    }

    it('removes the mapping of the deleted user and no other', async () => {
      const t = setup();
      await t.store.putIfAbsent('user_1', 'cus_test_1');
      await t.store.putIfAbsent('user_2', 'cus_test_2');
      await t.onDeleted(deleted('user_1'));
      expect(await t.store.get('user_1')).toBeUndefined();
      expect(await t.store.get('user_2')).toBe('cus_test_2');
      expect(t.logs).toEqual([{ code: 'mapping_removed' }]);
    });

    it('is harmless when delivered twice, and for a user that never had a mapping', async () => {
      const t = setup();
      await t.store.putIfAbsent('user_1', 'cus_test_1');
      await t.onDeleted(deleted('user_1'));
      await t.onDeleted(deleted('user_1'));
      await t.onDeleted({ ...deleted('user_1'), id: 'evt-auth-del-2' });
      await t.onDeleted(deleted('never_seen'));
      expect(await t.store.get('user_1')).toBeUndefined();
      expect(t.logs.map((l) => l.code)).toEqual([
        'mapping_removed',
        'mapping_absent',
        'mapping_absent',
        'mapping_absent',
      ]);
    });

    it('runs two deliveries at the same time without failing', async () => {
      const t = setup();
      await t.store.putIfAbsent('user_1', 'cus_test_1');
      await Promise.all([t.onDeleted(deleted('user_1')), t.onDeleted(deleted('user_1'))]);
      expect(await t.store.get('user_1')).toBeUndefined();
      expect(t.logs.map((l) => l.code).sort()).toEqual(['mapping_absent', 'mapping_removed']);
    });

    it('skips an event with no usable user id, changing nothing', async () => {
      const t = setup();
      await t.store.putIfAbsent('user_1', 'cus_test_1');
      for (const event of [
        { id: 'e', data: {} },
        { id: 'e', data: { uid: '' } },
        { id: 'e', data: { uid: 42 } },
        { id: 'e', data: { uid: 'has/slash' } },
        { id: 'e', data: { uid: 'x'.repeat(129) } },
        {},
        null,
        'text',
      ]) {
        await t.onDeleted(event as never);
      }
      expect(await t.store.get('user_1')).toBe('cus_test_1');
      expect(t.logs).toHaveLength(8);
      expect(t.logs.every((l) => l.code === 'invalid_user')).toBe(true);
    });

    it('logs fixed codes only: no user id, email or customer id', async () => {
      const t = setup();
      await t.store.putIfAbsent('user_1', 'cus_test_1');
      await t.onDeleted(deleted('user_1'));
      await t.onDeleted(deleted(''));
      const text = JSON.stringify(t.logs);
      for (const secret of ['user_1', 'person@example', 'cus_test_1', 'A Person'])
        expect(text).not.toContain(secret);
      for (const entry of t.logs) expect(Object.keys(entry)).toEqual(['code']);
    });

    it('lets a failing logger change nothing', async () => {
      const t = setup();
      await t.store.putIfAbsent('user_1', 'cus_test_1');
      await createCustomerOnUserDeleted({
        store: t.store,
        stripe: createFakeBillingStripe().client,
        log: () => {
          throw new Error('logger down');
        },
      })(deleted('user_1'));
      expect(await t.store.get('user_1')).toBeUndefined();
    });

    it('refuses a store that cannot remove a mapping when it is created', () => {
      expect(() => createCustomerOnUserDeleted({ store: {} as never })).toThrow(TypeError);
      expect(() =>
        createCustomerOnUserDeleted({
          store: {
            get: () => Promise.resolve(undefined),
            putIfAbsent: () => Promise.resolve('x'),
          } as never,
        }),
      ).toThrow(TypeError);
    });
  },
);

describe('the Auth user-deleted handler and the rest of the data', () => {
  it('leaves payment, invoice, subscription and entitlement documents alone and deletes no customer', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreCustomerStore(db);
    await store.putIfAbsent('user_1', 'cus_test_1');
    for (const path of [
      'stripePayments/pi_1',
      'stripeInvoices/in_1',
      'stripeSubscriptions/sub_1',
      'stripeEntitlements/user_1',
      'stripeEvents/evt_1',
    ]) {
      db.docs.set(path, { firebaseUid: 'user_1', uid: 'user_1' });
    }
    const before = new Map([...db.docs].filter(([k]) => !k.startsWith('stripeCustomers/')));
    const billing = createFakeBillingStripe();
    await createCustomerOnUserDeleted({ store, stripe: billing.client })(deleted('user_1'));
    expect(billing.deleted.size).toBe(0);
    expect([...db.docs.keys()].some((k) => k.startsWith('stripeCustomers/'))).toBe(false);
    expect(new Map(db.docs)).toEqual(before);
  });

  it('needs no Stripe client when it is told to leave the subscriptions', async () => {
    const fake = createFakeStripe();
    const store = createMemoryCustomerStore();
    await createCustomerOnUserCreated({ stripe: fake.client, store })({
      id: 'e',
      data: { uid: 'user_1' },
    });
    await createCustomerOnUserDeleted({ store, cancelSubscriptions: false })(deleted('user_1'));
    expect(fake.customerCalls).toHaveLength(1);
    expect(fake.sessionCalls).toHaveLength(0);
  });

  it('lets the same user get a customer again after the mapping was removed, as a new user would', async () => {
    const fake = createFakeStripe();
    const store = createMemoryCustomerStore();
    const created = createCustomerOnUserCreated({ stripe: fake.client, store });
    await created({ id: 'e1', data: { uid: 'user_1' } });
    await createCustomerOnUserDeleted({ store, cancelSubscriptions: false })(deleted('user_1'));
    await created({ id: 'e2', data: { uid: 'user_1' } });
    expect(await store.get('user_1')).toMatch(/^cus_/);
  });
});
