import { describe, expect, it } from 'vitest';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { createWebhookHandler, type LogEntry } from '../src/webhook/handler.js';
import { createCustomerRecordHandlers } from '../src/customers/handlers.js';
import type {
  CustomerRecordState,
  CustomerRecordStore,
  TaxIdsState,
} from '../src/customers/types.js';
import { createFirestoreCustomerRecordStore } from '../src/customers/firestore-record-store.js';
import { createCustomerRecordsStripeClient } from '../src/customers/stripe-client.js';
import type { CustomerRecordObject, CustomerRecordsStripeClient } from '../src/customers/types.js';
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

/** A stored document without its revision mark. */
const plain = (data: Record<string, unknown> | undefined) => {
  const rest = { ...data };
  delete rest['revision'];
  return rest;
};

function setup(
  answer: CustomerRecordObject | Error = customer(),
  wrap?: (store: CustomerRecordStore) => CustomerRecordStore,
) {
  const state = { answer };
  const calls: string[] = [];
  const client: CustomerRecordsStripeClient = {
    customers: {
      retrieve(id) {
        calls.push(id);
        return state.answer instanceof Error
          ? Promise.reject(state.answer)
          : Promise.resolve(state.answer);
      },
    },
  };
  const clock = { ms: NOW_MS };
  const db = createFakePaymentDb();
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
    log: (entry) => logs.push(entry),
  });
  const send = (
    id: string,
    type: string,
    object: Record<string, unknown> = { id: 'cus_test_0001', object: 'customer' },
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

describe('customer events', () => {
  it('registers exactly the three customer events', () => {
    const handlers = createCustomerRecordHandlers({
      erased: false,
      stripe: { customers: { retrieve: () => Promise.resolve(customer()) } },
      customers: createFirestoreCustomerRecordStore(createFakePaymentDb()),
    });
    expect(Object.keys(handlers).sort()).toEqual([
      'customer.created',
      'customer.deleted',
      'customer.updated',
    ]);
  });

  it('writes only the kept fields from the fetched customer, never from the event body', async () => {
    const t = setup(customer({ tax_exempt: 'exempt' }));
    const response = await t.send('evt_test_c1', 'customer.created', {
      id: 'cus_test_0001',
      email: 'a@example.test',
      name: 'A',
      tax_exempt: 'none',
      address: { city: 'x' },
      metadata: { firebaseUid: 'someone_else' },
    });
    expect(response.body).toEqual({ received: true, outcome: 'applied' });
    expect(t.calls).toEqual(['cus_test_0001', 'cus_test_0001']); // read, written, then read once more
    expect(plain(t.db.docs.get(DOC))).toEqual({
      firebaseUid: 'user_test_1',
      deleted: false,
      taxExempt: 'exempt',
      created: 1_798_765_000,
      observedAt: NOW_MS,
    });
  });

  it('keeps no email, name, address, phone or other metadata, even when the customer object has them', async () => {
    const t = setup({
      ...customer(),
      email: 'a@example.test',
      name: 'A Person',
      phone: '+441234',
      address: { line1: '1 Road' },
      metadata: { firebaseUid: 'user_test_1', secret: 'x' },
    } as CustomerRecordObject);
    await t.send('evt_test_c1', 'customer.created');
    const text = JSON.stringify(t.db.docs.get(DOC));
    for (const leaked of ['example.test', 'A Person', '+4412', 'Road', 'secret'])
      expect(text).not.toContain(leaked);
  });

  it('updates the record on customer.updated, and a tax_exempt change shows', async () => {
    const t = setup();
    await t.send('evt_test_c1', 'customer.created');
    t.state.answer = customer({ tax_exempt: 'reverse' });
    t.clock.ms += 1_000;
    await t.send('evt_test_u1', 'customer.updated');
    expect(t.db.docs.get(DOC)).toMatchObject({
      taxExempt: 'reverse',
      deleted: false,
      observedAt: NOW_MS + 1_000,
    });
  });

  it('writes a customer with no tax_exempt as null', async () => {
    const t = setup(customer({ tax_exempt: null }));
    await t.send('evt_test_c1', 'customer.created');
    expect(t.db.docs.get(DOC)).toMatchObject({ taxExempt: null });
  });

  it('marks the record deleted on customer.deleted, keeping the user id, and clears the tax setting', async () => {
    const t = setup();
    await t.send('evt_test_c1', 'customer.created');
    t.state.answer = { id: 'cus_test_0001', deleted: true };
    t.clock.ms += 1_000;
    await t.send('evt_test_d1', 'customer.deleted');
    expect(plain(t.db.docs.get(DOC))).toEqual({
      firebaseUid: 'user_test_1',
      deleted: true,
      taxExempt: null,
      created: 1_798_765_000,
      observedAt: NOW_MS + 1_000,
    });
  });

  it('writes nothing for a deleted customer the kit never stored', async () => {
    const t = setup({ id: 'cus_test_0001', deleted: true });
    const response = await t.send('evt_test_d1', 'customer.deleted');
    expect(response.body).toEqual({ received: true, outcome: 'skipped' });
    expect(t.db.docs.size).toBe(0);
    expect(t.logs.at(-1)).toMatchObject({ code: 'skipped', reason: 'unknown_customer' });
  });

  it('does not bring a deleted customer back when a late update arrives', async () => {
    const t = setup({ id: 'cus_test_0001', deleted: true });
    t.db.docs.set(DOC, {
      firebaseUid: 'user_test_1',
      deleted: false,
      taxExempt: 'none',
      created: 1,
      observedAt: 1,
    });
    await t.send('evt_test_d1', 'customer.deleted');
    t.state.answer = customer();
    t.clock.ms += 1_000;
    await t.send('evt_test_u1', 'customer.updated');
    expect(t.db.docs.get(DOC)).toMatchObject({ deleted: true });
  });

  it('writes what Stripe says now on each event, whatever the clock says', async () => {
    const t = setup(customer({ tax_exempt: 'exempt' }));
    await t.send('evt_test_u2', 'customer.updated');
    t.state.answer = customer({ tax_exempt: 'none' });
    t.clock.ms -= 60_000; // an instance whose clock is behind
    await t.send('evt_test_u1', 'customer.updated');
    expect(t.db.docs.get(DOC)).toMatchObject({ taxExempt: 'none' });
  });

  it('retries a conflict with a new fetch, and answers 500 after five conflicts in a row', async () => {
    let conflicts = 0;
    const t = setup(customer(), (real) => ({
      ...real,
      apply: ((id: string, state: CustomerRecordState, expected: string, taxIds?: TaxIdsState) =>
        conflicts-- > 0
          ? Promise.resolve('conflict')
          : real.apply(id, state, expected, taxIds)) as CustomerRecordStore['apply'],
    }));
    conflicts = 2;
    expect((await t.send('evt_test_k1', 'customer.updated')).status).toBe(200);
    expect(t.calls).toHaveLength(4); // three fetches, then the look for a deletion
    expect(t.db.docs.get(DOC)).toMatchObject({ taxExempt: 'none' });
    conflicts = Infinity;
    t.calls.length = 0;
    expect((await t.send('evt_test_k2', 'customer.updated')).status).toBe(500);
    expect(t.calls).toHaveLength(5);
  });

  it('lets five simultaneous events for one customer all finish', async () => {
    const t = setup();
    const answers = await Promise.all(
      Array.from({ length: 5 }, (_, i) => t.send(`evt_test_s${String(i)}`, 'customer.updated')),
    );
    expect(answers.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(t.db.docs.get(DOC)).toMatchObject({ firebaseUid: 'user_test_1', deleted: false });
  });

  it('reads a legacy record with no revision field and writes it', async () => {
    const t = setup(customer({ tax_exempt: 'reverse' }));
    t.db.docs.set(DOC, {
      firebaseUid: 'user_test_1',
      deleted: false,
      taxExempt: 'none',
      observedAt: 500,
    });
    await t.send('evt_test_l1', 'customer.updated');
    expect(t.db.docs.get(DOC)).toMatchObject({ taxExempt: 'reverse' });
    expect(typeof t.db.docs.get(DOC)?.['revision']).toBe('string');
  });

  it('keeps a deleted customer deleted when a later event still shows a live one', async () => {
    const t = setup();
    await t.send('evt_test_c1', 'customer.created');
    t.state.answer = { id: 'cus_test_0001', deleted: true };
    await t.send('evt_test_d1', 'customer.deleted');
    t.state.answer = customer();
    await t.send('evt_test_u1', 'customer.updated');
    expect(t.db.docs.get(DOC)).toMatchObject({ deleted: true, taxExempt: null });
  });

  it('is repeat-safe: a repeat delivery fetches and writes nothing more', async () => {
    const t = setup();
    await t.send('evt_test_c1', 'customer.created');
    expect((await t.send('evt_test_c1', 'customer.created')).body).toEqual({
      received: true,
      duplicate: true,
    });
    expect(t.calls).toHaveLength(2); // both of the first delivery
    expect(t.db.transactions).toBe(2); // one to read the revision, one to write
  });

  it('keeps fields that other code sets on the same document', async () => {
    const t = setup();
    t.db.docs.set(DOC, { note: 'kept', observedAt: 1 });
    await t.send('evt_test_c1', 'customer.created');
    expect(t.db.docs.get(DOC)).toMatchObject({ note: 'kept', firebaseUid: 'user_test_1' });
  });

  it('skips a customer with no usable user id, a live one, another one than named, and an event with no customer id', async () => {
    const cases: [CustomerRecordObject, string, Record<string, unknown> | undefined][] = [
      [customer({ metadata: {} }), 'no_user_id', undefined],
      [customer({ metadata: null }), 'no_user_id', undefined],
      [customer({ metadata: { firebaseUid: 'has/slash' } }), 'no_user_id', undefined],
      [customer({ livemode: true }), 'live_object', undefined],
      [customer({ id: 'cus_other' }), 'object_mismatch', undefined],
      [customer(), 'no_customer_id', { id: 'x' }],
    ];
    for (const [answer, reason, object] of cases) {
      const t = setup(answer);
      await t.send('evt_test_c1', 'customer.updated', object);
      expect(t.db.docs.size, reason).toBe(0);
      expect(t.logs.at(-1), reason).toMatchObject({ code: 'skipped', reason });
    }
  });

  it('answers 500 and records nothing when Stripe fails, so the retry runs again and works', async () => {
    const t = setup(new Error('stripe down'));
    expect((await t.send('evt_test_c1', 'customer.created')).status).toBe(500);
    expect(t.db.docs.size).toBe(0);
    t.state.answer = customer();
    expect((await t.send('evt_test_c1', 'customer.created')).status).toBe(200);
    expect(t.db.docs.get(DOC)).toMatchObject({ firebaseUid: 'user_test_1' });
  });

  it('refuses an unusable client, store or collection when created', () => {
    const ok = {
      customers: createFirestoreCustomerRecordStore(createFakePaymentDb()),
      stripe: { customers: { retrieve: () => Promise.resolve(customer()) } },
    };
    expect(() =>
      createCustomerRecordHandlers({ erased: false, ...ok, stripe: {} as never }),
    ).toThrow(TypeError);
    expect(() =>
      createCustomerRecordHandlers({ erased: false, ...ok, customers: {} as never }),
    ).toThrow(TypeError);
    expect(() => createFirestoreCustomerRecordStore({} as never)).toThrow(TypeError);
    expect(() =>
      createFirestoreCustomerRecordStore(createFakePaymentDb(), { collection: 'a/b' }),
    ).toThrow(TypeError);
  });
});

describe('createCustomerRecordsStripeClient', () => {
  it('refuses a publishable key, without echoing it, and makes no call when created', () => {
    const publishable = ['pk', 'live', 'A1b2C3d4E5f6G7h8I9j0K1l2'].join('_');
    expect(() => createCustomerRecordsStripeClient(publishable)).toThrow(
      'secret or restricted key',
    );
    const test = ['sk', 'test', 'A1b2C3d4E5f6G7h8I9j0K1l2'].join('_');
    expect(typeof createCustomerRecordsStripeClient(test).customers.retrieve).toBe('function');
  });
});
