import { describe, expect, it } from 'vitest';
import { composeHandlers } from '../src/webhook/compose.js';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { createWebhookHandler, type LogEntry } from '../src/webhook/handler.js';
import { createEntitlementHandlers } from '../src/entitlements/handlers.js';
import { createFirestoreEntitlementStore } from '../src/entitlements/firestore-entitlement-store.js';
import type {
  ActiveEntitlements,
  CustomerObject,
  EntitlementsStripeClient,
} from '../src/entitlements/types.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';
import { FAKE_SECRET, eventBody, header } from './support/sign.js';

const NOW_MS = Date.parse('2026-11-20T12:00:00Z');
const TYPE = 'entitlements.active_entitlement_summary.updated';
const DOC = 'stripeEntitlements/user_1';

const customer = (over: Partial<CustomerObject> = {}): CustomerObject => ({
  id: 'cus_test_1',
  livemode: false,
  metadata: { firebaseUid: 'user_1' },
  ...over,
});

function setup() {
  const state = {
    customer: customer() as CustomerObject | Error,
    list: { lookupKeys: ['sso', 'export'], truncated: false } as ActiveEntitlements | Error,
    hold: [] as Promise<void>[],
    entered: undefined as (() => void) | undefined,
  };
  const calls: string[] = [];
  const stripe: EntitlementsStripeClient = {
    customers: {
      retrieve(id) {
        calls.push(`customer:${id}`);
        return state.customer instanceof Error
          ? Promise.reject(state.customer)
          : Promise.resolve(state.customer);
      },
    },
    entitlements: {
      async listActive(id) {
        calls.push(`list:${id}`);
        const seen = state.list; // what Stripe says at the moment of the request
        state.entered?.();
        const hold = state.hold.shift();
        if (hold !== undefined) await hold;
        if (seen instanceof Error) throw seen;
        return seen;
      },
    },
  };
  const clock = { ms: NOW_MS };
  const db = createFakePaymentDb();
  const logs: LogEntry[] = [];
  const events = createMemoryEventStore();
  const handle = createWebhookHandler({
    endpointSecret: FAKE_SECRET,
    store: events,
    handlers: createEntitlementHandlers({
      erased: false,
      stripe,
      entitlements: createFirestoreEntitlementStore(db),
      now: () => clock.ms,
    }),
    now: () => clock.ms,
    log: (entry) => logs.push(entry),
  });
  const send = (id: string, object: Record<string, unknown>) => {
    const body = eventBody({ id, type: TYPE, data: { object } });
    return handle({
      method: 'POST',
      headers: { 'stripe-signature': header(FAKE_SECRET, Math.floor(clock.ms / 1000), body) },
      rawBody: body,
    });
  };
  const summary = (extra: Record<string, unknown> = {}) => ({
    object: 'entitlements.active_entitlement_summary',
    customer: 'cus_test_1',
    livemode: false,
    ...extra,
  });
  return { state, calls, db, logs, events, send, summary, clock };
}

describe('entitlements.active_entitlement_summary.updated', () => {
  it('fetches the customer and the active entitlements again and stores the lookup keys, sorted, not what the event body lists', async () => {
    const t = setup();
    const response = await t.send(
      'evt_test_1',
      t.summary({ entitlements: { data: [{ lookup_key: 'from-the-body' }] } }),
    );
    expect(response).toEqual({ status: 200, body: { received: true, outcome: 'applied' } });
    // the customer is read once more after features were written, in case it was deleted meanwhile
    expect(t.calls).toEqual(['customer:cus_test_1', 'list:cus_test_1', 'customer:cus_test_1']);
    const { revision, ...stored } = t.db.docs.get(DOC) as Record<string, unknown>;
    expect(typeof revision).toBe('string');
    expect(stored).toEqual({
      customerId: 'cus_test_1',
      features: ['export', 'sso'],
      truncated: false,
      observedAt: NOW_MS,
    });
  });

  it('grants a new feature and revokes one that is gone, down to an empty list', async () => {
    const t = setup();
    await t.send('evt_test_1', t.summary());
    t.clock.ms += 60_000;
    t.state.list = { lookupKeys: ['export'], truncated: false };
    await t.send('evt_test_2', t.summary());
    expect(t.db.docs.get(DOC)?.['features']).toEqual(['export']);
    t.clock.ms += 60_000;
    t.state.list = { lookupKeys: [], truncated: false };
    await t.send('evt_test_3', t.summary());
    expect(t.db.docs.get(DOC)?.['features']).toEqual([]);
  });

  it('writes nothing more for a repeat delivery and does not fetch again', async () => {
    const t = setup();
    await t.send('evt_test_1', t.summary());
    expect((await t.send('evt_test_1', t.summary())).body).toEqual({
      received: true,
      duplicate: true,
    });
    expect(t.calls).toHaveLength(3);
    expect(t.db.transactions).toBe(2); // the revision read before the list, and the write
  });

  it('keeps the newer record when a slow older fetch finishes last (out of order)', async () => {
    const t = setup();
    let release: () => void = () => undefined;
    t.state.hold = [new Promise<void>((resolve) => (release = resolve))];
    const reached = new Promise<void>((resolve) => (t.state.entered = resolve));
    const first = t.send('evt_test_o1', t.summary()); // reads the old list, then waits
    await reached;
    t.state.entered = undefined;
    t.state.list = { lookupKeys: [], truncated: false }; // the feature was revoked meanwhile
    t.clock.ms += 1000;
    await t.send('evt_test_o2', t.summary());
    release();
    await first;
    expect(t.db.docs.get(DOC)).toMatchObject({ features: [], observedAt: NOW_MS + 1000 });
  });

  it('removes duplicates, drops values that are not plain lookup keys and keeps the truncated flag', async () => {
    const t = setup();
    t.state.list = {
      lookupKeys: ['b', 'a', 'a', 'has space', '', 'x'.repeat(100), 'ok_key-1.2'],
      truncated: true,
    };
    await t.send('evt_test_1', t.summary());
    expect(t.db.docs.get(DOC)).toMatchObject({
      features: ['a', 'b', 'ok_key-1.2'],
      truncated: true,
    });
  });

  it('skips a customer with no user id, a deleted customer, a live-mode customer, a mismatched object and a body with no customer', async () => {
    const none = setup();
    none.state.customer = customer({ metadata: {} });
    await none.send('evt_test_u1', none.summary());
    expect(none.logs.at(-1)).toMatchObject({ code: 'skipped', reason: 'no_user_id' });
    expect(none.db.docs.size).toBe(0);
    const gone = setup();
    gone.state.customer = customer({ deleted: true, metadata: null });
    await gone.send('evt_test_u2', gone.summary());
    expect(gone.logs.at(-1)).toMatchObject({ reason: 'customer_deleted' });
    const live = setup();
    live.state.customer = customer({ livemode: true });
    await live.send('evt_test_u3', live.summary());
    expect(live.logs.at(-1)).toMatchObject({ reason: 'live_object' });
    const other = setup();
    other.state.customer = customer({ id: 'cus_test_other' });
    await other.send('evt_test_u4', other.summary());
    expect(other.logs.at(-1)).toMatchObject({ reason: 'object_mismatch' });
    const bad = setup();
    await bad.send('evt_test_u5', { object: 'x' });
    expect(bad.logs.at(-1)).toMatchObject({ reason: 'no_customer_id' });
    await bad.send('evt_test_u6', { customer: 'in_test_1' });
    expect(bad.logs.at(-1)).toMatchObject({ reason: 'no_customer_id' });
    expect(bad.calls).toEqual([]);
    for (const t of [none, gone, live, other])
      expect(t.calls.some((c) => c.startsWith('list:'))).toBe(false);
  });

  it('accepts a customer object in the event as well as an id', async () => {
    const t = setup();
    await t.send('evt_test_1', t.summary({ customer: { id: 'cus_test_1' } }));
    expect(t.db.docs.get(DOC)).toBeDefined();
  });

  it('answers 500 and records nothing when a fetch or the write fails, and the retry works', async () => {
    const t = setup();
    t.state.customer = new Error('stripe down');
    expect((await t.send('evt_test_r1', t.summary())).status).toBe(500);
    t.state.customer = customer();
    t.state.list = new Error('stripe down');
    expect((await t.send('evt_test_r1', t.summary())).status).toBe(500);
    t.state.list = { lookupKeys: ['export'], truncated: false };
    t.db.failNextCommit = new Error('store down');
    expect((await t.send('evt_test_r1', t.summary())).status).toBe(500);
    expect(t.events.size()).toBe(0);
    expect((await t.send('evt_test_r1', t.summary())).status).toBe(200);
    expect(t.db.docs.get(DOC)?.['features']).toEqual(['export']);
  });

  it('keeps no email, name, address or event body in the document', async () => {
    const t = setup();
    t.state.customer = {
      ...customer(),
      email: 'a@example.test',
      name: 'Fictional',
    } as CustomerObject;
    await t.send('evt_test_p1', t.summary({ email: 'b@example.test' }));
    expect(Object.keys(t.db.docs.get(DOC) ?? {}).sort()).toEqual([
      'customerId',
      'features',
      'observedAt',
      'revision',
      'truncated',
    ]);
  });
});

describe('createEntitlementHandlers', () => {
  it('registers its two event types, joins other handlers of them through composition, and refuses an unusable client or store', () => {
    const stripe = {
      customers: { retrieve: () => Promise.reject(new Error('x')) },
      entitlements: { listActive: () => Promise.reject(new Error('x')) },
    };
    const entitlements = createFirestoreEntitlementStore(createFakePaymentDb());
    const handlers = createEntitlementHandlers({ erased: false, stripe, entitlements });
    expect(Object.keys(handlers)).toEqual([TYPE, 'customer.deleted']);
    expect(
      Object.keys(
        composeHandlers(handlers, { 'customer.subscription.updated': () => Promise.resolve() }),
      ).sort(),
    ).toEqual(['customer.deleted', 'customer.subscription.updated', TYPE]);
    expect(() =>
      createEntitlementHandlers({ erased: false, stripe: {} as never, entitlements }),
    ).toThrow(TypeError);
    expect(() =>
      createEntitlementHandlers({ erased: false, stripe, entitlements: {} as never }),
    ).toThrow(TypeError);
  });
});
