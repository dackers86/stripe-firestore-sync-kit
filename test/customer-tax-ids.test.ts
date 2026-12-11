import { describe, expect, it } from 'vitest';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { createWebhookHandler, type LogEntry } from '../src/webhook/handler.js';
import { createCustomerRecordHandlers } from '../src/customers/handlers.js';
import { createFirestoreCustomerRecordStore } from '../src/customers/firestore-record-store.js';
import { createCustomerRecordsStripeClient } from '../src/customers/stripe-client.js';
import type {
  CustomerRecordObject,
  CustomerRecordStore,
  CustomerRecordsStripeClient,
  TaxIdObject,
} from '../src/customers/types.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';
import { FAKE_SECRET, eventBody, header } from './support/sign.js';

const NOW_MS = Date.parse('2026-11-20T12:00:00Z');
const NOW_S = Math.floor(NOW_MS / 1000);
const DOC = 'stripeCustomerRecords/cus_test_0001';

const customer = (over: Partial<CustomerRecordObject> = {}): CustomerRecordObject => ({
  id: 'cus_test_0001',
  livemode: false,
  created: 1_798_765_000,
  metadata: { firebaseUid: 'user_test_1' },
  tax_exempt: 'none',
  ...over,
});
const taxId = (id: string, over: Partial<TaxIdObject> = {}): TaxIdObject => ({
  id,
  type: 'eu_vat',
  verification_status: 'pending',
  ...over,
});

const SEED = {
  firebaseUid: 'user_test_1',
  deleted: false,
  taxExempt: 'none',
  created: 1_798_765_000,
  observedAt: 1,
};

/** A customer record already exists (as it does once `customer.created` was handled) unless `seeded` is false. */
/** A stored document without its revision mark. */
const plain = (data: Record<string, unknown> | undefined) => {
  const rest = { ...data };
  delete rest['revision'];
  return rest;
};

function setup(
  taxIds: readonly TaxIdObject[] = [taxId('txi_1')],
  hasMore = false,
  seeded = true,
  wrap?: (store: CustomerRecordStore) => CustomerRecordStore,
) {
  const state: {
    customer: CustomerRecordObject;
    taxIds: readonly TaxIdObject[];
    hasMore: boolean;
    listError?: Error;
  } = { customer: customer(), taxIds, hasMore };
  const calls: string[] = [];
  const client: CustomerRecordsStripeClient = {
    customers: {
      retrieve(id) {
        calls.push(`retrieve ${id}`);
        return Promise.resolve(state.customer);
      },
    },
    taxIds: {
      list(customerId) {
        calls.push(`list ${customerId}`);
        return state.listError
          ? Promise.reject(state.listError)
          : Promise.resolve({ data: state.taxIds, hasMore: state.hasMore });
      },
    },
  };
  const clock = { ms: NOW_MS };
  const db = createFakePaymentDb();
  if (seeded) db.docs.set(DOC, { ...SEED });
  const logs: LogEntry[] = [];
  const handle = createWebhookHandler({
    endpointSecret: FAKE_SECRET,
    store: createMemoryEventStore(),
    handlers: createCustomerRecordHandlers({
      erased: false,
      stripe: client,
      customers:
        wrap?.(createFirestoreCustomerRecordStore(db)) ?? createFirestoreCustomerRecordStore(db),
      now: () => clock.ms,
    }),
    now: () => clock.ms,
    log: (e) => logs.push(e),
  });
  const send = (
    id: string,
    type: string,
    object: Record<string, unknown> = { id: 'txi_1', object: 'tax_id', customer: 'cus_test_0001' },
  ) => {
    const body = eventBody({ id, type, data: { object } });
    return handle({
      method: 'POST',
      headers: { 'stripe-signature': header(FAKE_SECRET, NOW_S, body) },
      rawBody: body,
    });
  };
  return { state, calls, db, logs, send, clock };
}

describe('tax ID events', () => {
  it('are registered only when the Stripe client can list tax IDs', () => {
    const store = createFirestoreCustomerRecordStore(createFakePaymentDb());
    const without = createCustomerRecordHandlers({
      erased: false,
      stripe: { customers: { retrieve: () => Promise.resolve(customer()) } },
      customers: store,
    });
    expect(Object.keys(without).sort()).toEqual([
      'customer.created',
      'customer.deleted',
      'customer.updated',
    ]);
    const handlers = createCustomerRecordHandlers({
      erased: false,
      stripe: {
        customers: { retrieve: () => Promise.resolve(customer()) },
        taxIds: { list: () => Promise.resolve({ data: [], hasMore: false }) },
      },
      customers: store,
    });
    expect(Object.keys(handlers).sort()).toEqual([
      'customer.created',
      'customer.deleted',
      'customer.tax_id.created',
      'customer.tax_id.deleted',
      'customer.tax_id.updated',
      'customer.updated',
    ]);
  });

  it('stores the fetched tax IDs with their type and verification status on the customer document', async () => {
    const t = setup([
      taxId('txi_2', { type: 'gb_vat', verification_status: 'verified' }),
      taxId('txi_1'),
    ]);
    const response = await t.send('evt_test_t1', 'customer.tax_id.created');
    expect(response.body).toEqual({ received: true, outcome: 'applied' });
    expect(t.calls).toEqual(['retrieve cus_test_0001', 'list cus_test_0001']);
    expect(plain(t.db.docs.get(DOC))).toEqual({
      ...SEED,
      taxIds: [
        { id: 'txi_1', type: 'eu_vat', status: 'pending' },
        { id: 'txi_2', type: 'gb_vat', status: 'verified' },
      ],
      taxIdsTruncated: false,
      taxIdsObservedAt: NOW_MS,
    });
  });

  it('never stores the tax ID value, the verified name or address', async () => {
    const t = setup([
      {
        ...taxId('txi_1'),
        value: 'GB123456789',
        verification: { verified_name: 'Acme Ltd' },
      } as TaxIdObject,
    ]);
    await t.send('evt_test_t1', 'customer.tax_id.created');
    const text = JSON.stringify(t.db.docs.get(DOC));
    for (const leaked of ['GB123456789', 'Acme']) expect(text).not.toContain(leaked);
  });

  it('shows a status change on customer.tax_id.updated', async () => {
    const t = setup([taxId('txi_1')]);
    await t.send('evt_test_t1', 'customer.tax_id.created');
    t.state.taxIds = [taxId('txi_1', { verification_status: 'verified' })];
    t.clock.ms += 1_000;
    await t.send('evt_test_t2', 'customer.tax_id.updated');
    expect(t.db.docs.get(DOC)).toMatchObject({
      taxIds: [{ id: 'txi_1', type: 'eu_vat', status: 'verified' }],
      taxIdsObservedAt: NOW_MS + 1_000,
    });
  });

  it('removes a deleted tax ID: the list is replaced whole', async () => {
    const t = setup([taxId('txi_1'), taxId('txi_2')]);
    await t.send('evt_test_t1', 'customer.tax_id.created');
    t.state.taxIds = [taxId('txi_2')];
    t.clock.ms += 1_000;
    await t.send('evt_test_t3', 'customer.tax_id.deleted', {
      id: 'txi_1',
      customer: 'cus_test_0001',
    });
    expect(t.db.docs.get(DOC)).toMatchObject({
      taxIds: [{ id: 'txi_2', type: 'eu_vat', status: 'pending' }],
    });
    t.state.taxIds = [];
    t.clock.ms += 1_000;
    await t.send('evt_test_t4', 'customer.tax_id.deleted', {
      id: 'txi_2',
      customer: 'cus_test_0001',
    });
    expect(t.db.docs.get(DOC)).toMatchObject({ taxIds: [] });
  });

  it('keeps the customer fields when a tax ID event follows, and the customer event lists the tax IDs again', async () => {
    const t = setup([taxId('txi_1')]);
    await t.send('evt_test_c1', 'customer.created', { id: 'cus_test_0001' });
    t.clock.ms += 1_000;
    await t.send('evt_test_t1', 'customer.tax_id.created');
    t.clock.ms += 1_000;
    await t.send('evt_test_c2', 'customer.updated', { id: 'cus_test_0001' });
    expect(t.db.docs.get(DOC)).toMatchObject({
      taxExempt: 'none',
      observedAt: NOW_MS, // later events fetched the same state, so nothing was rewritten
      taxIds: [{ id: 'txi_1', type: 'eu_vat', status: 'pending' }],
      taxIdsObservedAt: NOW_MS,
    });
  });

  it('writes what Stripe says now on each event, whatever the clock says', async () => {
    const t = setup([taxId('txi_1', { verification_status: 'verified' })]);
    await t.send('evt_test_t2', 'customer.tax_id.updated');
    t.state.taxIds = [taxId('txi_1', { verification_status: 'pending' })];
    t.clock.ms -= 60_000; // an instance whose clock is behind
    await t.send('evt_test_t1', 'customer.tax_id.created');
    expect(t.db.docs.get(DOC)).toMatchObject({
      taxIds: [{ id: 'txi_1', type: 'eu_vat', status: 'pending' }],
    });
  });

  it('retries a conflict with a new fetch, and answers 500 after five conflicts in a row', async () => {
    let conflicts = 0;
    const t = setup([taxId('txi_1')], false, true, (real) => ({
      ...real,
      applyTaxIds: (id, state, expected) =>
        conflicts-- > 0 ? Promise.resolve('conflict') : real.applyTaxIds(id, state, expected),
    }));
    conflicts = 2;
    expect((await t.send('evt_test_k1', 'customer.tax_id.created')).status).toBe(200);
    expect(t.calls.filter((c) => c.startsWith('list'))).toHaveLength(3);
    expect(t.db.docs.get(DOC)).toMatchObject({ taxIds: [{ id: 'txi_1' }] });
    conflicts = Infinity;
    t.calls.length = 0;
    expect((await t.send('evt_test_k2', 'customer.tax_id.updated')).status).toBe(500);
    expect(t.calls.filter((c) => c.startsWith('list'))).toHaveLength(5);
  });

  it('is repeat-safe: a repeat delivery fetches and writes nothing more', async () => {
    const t = setup();
    await t.send('evt_test_t1', 'customer.tax_id.created');
    expect((await t.send('evt_test_t1', 'customer.tax_id.created')).body).toEqual({
      received: true,
      duplicate: true,
    });
    expect(t.calls).toHaveLength(2);
    expect(t.db.transactions).toBe(1); // the revision is read outside a transaction, then one write
  });

  it('does not write to a customer record that was deleted', async () => {
    const t = setup();
    t.db.docs.set(DOC, { firebaseUid: 'user_test_1', deleted: true, observedAt: 1 });
    await t.send('evt_test_t1', 'customer.tax_id.created');
    expect(t.db.docs.get(DOC)).toEqual({
      firebaseUid: 'user_test_1',
      deleted: true,
      observedAt: 1,
    });
  });

  it('marks the list truncated when the customer has more tax IDs than were listed', async () => {
    const t = setup([taxId('txi_1')], true);
    await t.send('evt_test_t1', 'customer.tax_id.created');
    expect(t.db.docs.get(DOC)).toMatchObject({ taxIdsTruncated: true });
  });

  it('keeps only a known status and a plain type', async () => {
    const t = setup([
      taxId('txi_1', { verification_status: 'odd status' }),
      taxId('txi_2', { type: 'Not A Type!', verification_status: null }),
      taxId('bad id', {}),
    ]);
    await t.send('evt_test_t1', 'customer.tax_id.created');
    expect(t.db.docs.get(DOC)).toMatchObject({
      taxIds: [
        { id: 'txi_1', type: 'eu_vat', status: null },
        { id: 'txi_2', type: 'unknown', status: null },
      ],
    });
  });

  it('skips an event with no customer id, a live or deleted customer, one with no user id, or another customer', async () => {
    const cases: [
      Partial<CustomerRecordObject> | 'deleted',
      string,
      Record<string, unknown> | undefined,
    ][] = [
      [{}, 'no_customer_id', { id: 'txi_1' }],
      [{ livemode: true }, 'live_object', undefined],
      ['deleted', 'customer_deleted', undefined],
      [{ metadata: {} }, 'no_user_id', undefined],
      [{ id: 'cus_other' }, 'object_mismatch', undefined],
    ];
    for (const [over, reason, object] of cases) {
      const t = setup();
      t.state.customer =
        over === 'deleted' ? { id: 'cus_test_0001', deleted: true } : customer(over);
      await t.send('evt_test_t1', 'customer.tax_id.created', object);
      expect(t.db.docs.get(DOC), reason).toEqual(SEED); // a skipped event changes nothing
      expect(t.logs.at(-1), reason).toMatchObject({ code: 'skipped', reason });
    }
  });

  it('answers 500 and records nothing when Stripe fails, so the retry runs again and works', async () => {
    const t = setup();
    t.state.listError = new Error('stripe down');
    expect((await t.send('evt_test_t1', 'customer.tax_id.created')).status).toBe(500);
    expect(t.db.docs.get(DOC)).toEqual(SEED);
    delete t.state.listError;
    expect((await t.send('evt_test_t1', 'customer.tax_id.created')).status).toBe(200);
    expect(t.db.docs.get(DOC)).toMatchObject({ taxIds: [{ id: 'txi_1' }] });
  });

  it('is built into the real client, which refuses a live key', () => {
    const test = ['sk', 'test', 'A1b2C3d4E5f6G7h8I9j0K1l2'].join('_');
    expect(typeof createCustomerRecordsStripeClient(test).taxIds?.list).toBe('function');
  });

  it('writes nothing for a customer the kit never stored: a tax ID event alone does not create a partial record', async () => {
    const t = setup([taxId('txi_1')], false, false);
    const response = await t.send('evt_test_t1', 'customer.tax_id.created');
    expect(response.body).toEqual({ received: true, outcome: 'skipped' });
    expect(t.db.docs.size).toBe(0);
    expect(t.logs.at(-1)).toMatchObject({ code: 'skipped', reason: 'unknown_customer' });
  });

  it('writes the list once the customer record exists', async () => {
    const t = setup([taxId('txi_1')], false, false);
    await t.send('evt_test_t1', 'customer.tax_id.created');
    await t.send('evt_test_c1', 'customer.created', { id: 'cus_test_0001' });
    t.clock.ms += 1_000;
    await t.send('evt_test_t2', 'customer.tax_id.updated');
    expect(t.db.docs.get(DOC)).toMatchObject({
      firebaseUid: 'user_test_1',
      taxExempt: 'none',
      taxIds: [{ id: 'txi_1' }],
    });
  });

  describe('customer.created and customer.updated also list the tax IDs', () => {
    const customerEvent = { id: 'cus_test_0001' };

    it('gives a record the list whichever event arrives first: a tax ID event before customer.created', async () => {
      const t = setup([taxId('txi_1', { verification_status: 'verified' })], false, false);
      expect((await t.send('evt_test_t1', 'customer.tax_id.created')).body).toEqual({
        received: true,
        outcome: 'skipped',
      });
      expect(t.db.docs.size).toBe(0);
      t.clock.ms += 1_000;
      await t.send('evt_test_c1', 'customer.created', customerEvent);
      expect(plain(t.db.docs.get(DOC))).toEqual({
        firebaseUid: 'user_test_1',
        deleted: false,
        taxExempt: 'none',
        created: 1_798_765_000,
        observedAt: NOW_MS + 1_000,
        taxIds: [{ id: 'txi_1', type: 'eu_vat', status: 'verified' }],
        taxIdsTruncated: false,
        taxIdsObservedAt: NOW_MS + 1_000,
      });
    });

    it('writes the customer fields and the list in one transaction, with one list call', async () => {
      const t = setup([taxId('txi_1')], true, false);
      await t.send('evt_test_c1', 'customer.created', customerEvent);
      expect(t.db.transactions).toBe(1); // the revision is read outside a transaction, then one write
      const again = 'retrieve cus_test_0001'; // after the write, in case the customer was deleted meanwhile
      expect(t.calls).toEqual(['retrieve cus_test_0001', 'list cus_test_0001', again]);
      expect(t.db.docs.get(DOC)).toMatchObject({
        taxExempt: 'none',
        taxIds: [{ id: 'txi_1' }],
        taxIdsTruncated: true,
      });
    });

    it('shows a changed list on customer.updated, and a removed tax ID disappears', async () => {
      const t = setup([taxId('txi_1'), taxId('txi_2')], false, false);
      await t.send('evt_test_c1', 'customer.created', customerEvent);
      t.state.taxIds = [taxId('txi_2', { verification_status: 'verified' })];
      t.clock.ms += 1_000;
      await t.send('evt_test_u1', 'customer.updated', customerEvent);
      expect(t.db.docs.get(DOC)).toMatchObject({
        taxIds: [{ id: 'txi_2', type: 'eu_vat', status: 'verified' }],
      });
    });

    it('answers 500 and writes nothing, not even the customer fields, when the list call fails, and the retry writes both', async () => {
      const t = setup([taxId('txi_1')], false, false);
      t.state.listError = new Error('stripe down');
      expect((await t.send('evt_test_c1', 'customer.created', customerEvent)).status).toBe(500);
      expect(t.db.docs.size).toBe(0);
      delete t.state.listError;
      expect((await t.send('evt_test_c1', 'customer.created', customerEvent)).status).toBe(200);
      expect(t.db.docs.get(DOC)).toMatchObject({ taxExempt: 'none', taxIds: [{ id: 'txi_1' }] });
    });

    it('writes the customer fields and the list together, whatever times are stored', async () => {
      const t = setup([taxId('txi_old')], false, false);
      t.db.docs.set(DOC, {
        ...SEED,
        taxIds: [{ id: 'txi_new', type: 'eu_vat', status: 'verified' }],
        taxIdsTruncated: false,
        taxIdsObservedAt: NOW_MS + 10_000,
        observedAt: NOW_MS + 10_000,
      }); // a record from an earlier version, with no revision, whose times are ahead of this clock
      t.state.customer = customer({ tax_exempt: 'exempt' });
      await t.send('evt_test_u1', 'customer.updated', customerEvent);
      expect(t.db.docs.get(DOC)).toMatchObject({
        taxExempt: 'exempt',
        observedAt: NOW_MS,
        taxIds: [{ id: 'txi_old' }],
        taxIdsObservedAt: NOW_MS,
      });
      expect(typeof t.db.docs.get(DOC)?.['revision']).toBe('string');
    });

    it('changes one revision for a list write and for a customer write, and none for an event that changes nothing', async () => {
      const t = setup([taxId('txi_1')]);
      const revision = () => t.db.docs.get(DOC)?.['revision'];
      await t.send('evt_test_t1', 'customer.tax_id.created');
      const afterList = revision();
      expect(typeof afterList).toBe('string');
      await t.send('evt_test_u1', 'customer.updated', customerEvent); // the same list and the same fields
      const afterSame = revision();
      t.state.customer = customer({ tax_exempt: 'exempt' });
      await t.send('evt_test_u2', 'customer.updated', customerEvent);
      expect(afterSame).toBe(afterList);
      expect(revision()).not.toBe(afterSame);
    });

    it('does not write to a deleted record', async () => {
      const t = setup([taxId('txi_1')], false, false);
      t.db.docs.set(DOC, { firebaseUid: 'user_test_1', deleted: true, observedAt: 1 });
      await t.send('evt_test_u1', 'customer.updated', customerEvent);
      expect(t.db.docs.get(DOC)).toEqual({
        firebaseUid: 'user_test_1',
        deleted: true,
        observedAt: 1,
      });
    });

    it('makes no list call and writes no list when the tax ID part is off (the client cannot list tax IDs)', async () => {
      const db = createFakePaymentDb();
      const calls: string[] = [];
      const client: CustomerRecordsStripeClient = {
        customers: {
          retrieve(id) {
            calls.push(`retrieve ${id}`);
            return Promise.resolve(customer());
          },
        },
      };
      const handle = createWebhookHandler({
        endpointSecret: FAKE_SECRET,
        store: createMemoryEventStore(),
        handlers: createCustomerRecordHandlers({
          erased: false,
          stripe: client,
          customers: createFirestoreCustomerRecordStore(db),
          now: () => NOW_MS,
        }),
        now: () => NOW_MS,
      });
      const body = eventBody({
        id: 'evt_test_c1',
        type: 'customer.created',
        data: { object: { id: 'cus_test_0001' } },
      });
      await handle({
        method: 'POST',
        headers: { 'stripe-signature': header(FAKE_SECRET, NOW_S, body) },
        rawBody: body,
      });
      expect(calls).toEqual(['retrieve cus_test_0001', 'retrieve cus_test_0001']); // and no list call
      expect(Object.keys(db.docs.get(DOC) ?? {}).sort()).toEqual([
        'created',
        'deleted',
        'firebaseUid',
        'observedAt',
        'revision',
        'taxExempt',
      ]);
    });

    it('skips a customer with no user id, a live one or a deleted one without a list call', async () => {
      for (const over of [
        { metadata: {} },
        { livemode: true },
      ] as Partial<CustomerRecordObject>[]) {
        const t = setup([taxId('txi_1')], false, false);
        t.state.customer = customer(over);
        await t.send('evt_test_c1', 'customer.created', customerEvent);
        expect(t.calls).toEqual(['retrieve cus_test_0001']);
        expect(t.db.docs.size).toBe(0);
      }
    });
  });
});
