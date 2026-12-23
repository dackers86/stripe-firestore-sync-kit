import { describe, expect, it } from 'vitest';
import { createFirestoreErasedStore } from '../../src/erasure/erased-firestore-store.js';
import { parseWebhookSettings } from '../../src/kit/settings.js';
import { webhookFunction, webhookHandlers, type KitClients } from '../../src/kit/wire.js';
import { eventBody, FAKE_SECRET, header } from '../support/sign.js';
import { fakeRequest, fakeResponse } from '../support/fake-function.js';
import { createFakeDb } from './support/fake-db.js';
import { createFakeClients } from './support/fake-clients.js';

// Made-up key-shaped strings, built at run time.
const key = ['sk', 'test', 'x'.repeat(24)].join('_');

const settings = parseWebhookSettings({
  STRIPE_API_KEY: key,
  STRIPE_WEBHOOK_SECRET: FAKE_SECRET,
  ERASED_MARK_KEY: 'made-up-erasure-key-for-tests',
  EVENT_RETENTION_DAYS: 30,
});

const SUBSCRIPTION = [
  'created',
  'updated',
  'deleted',
  'paused',
  'resumed',
  'trial_will_end',
  'pending_update_applied',
  'pending_update_expired',
].map((name) => `customer.subscription.${name}`);
const INVOICE = [
  'paid',
  'payment_failed',
  'finalization_failed',
  'finalized',
  'payment_action_required',
  'voided',
  'marked_uncollectible',
  'upcoming',
].map((name) => `invoice.${name}`);
const PAYMENT = [
  'payment_intent.succeeded',
  'payment_intent.processing',
  'payment_intent.payment_failed',
  'payment_intent.canceled',
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed',
];
const REFUND = ['charge.refunded', 'refund.created', 'refund.updated', 'refund.failed'].concat(
  'charge.refund.updated',
);
const DISPUTE = ['created', 'updated', 'closed'].map((name) => `charge.dispute.${name}`);
const ENTITLEMENT = 'entitlements.active_entitlement_summary.updated';
/** The entitlement handlers also hear that a customer was deleted. */
const CUSTOMER_DELETED = 'customer.deleted';

function setup(options: Parameters<typeof createFakeClients>[0] = {}) {
  const db = createFakeDb();
  const fake = createFakeClients(options);
  const handle = webhookFunction(settings, db, fake.clients);
  let count = 0;
  const send = async (type: string, object: Record<string, unknown>, extra = {}) => {
    count += 1;
    const body = eventBody({ id: `evt_test_${String(count)}`, type, data: { object }, ...extra });
    const signed = header(FAKE_SECRET, Math.floor(Date.now() / 1000), body);
    const request = fakeRequest({ headers: { 'stripe-signature': signed }, rawBody: body });
    const response = fakeResponse();
    await handle(request, response);
    return { status: response.statusCode, body: response.body, request, response };
  };
  const records = () => [...db.docs.keys()].filter((path) => !path.startsWith('stripeEvents/'));
  return { db, send, records, calls: fake.calls, handle };
}

const PAYMENT_DOC = 'stripePayments/pi_test_0001';
const INVOICE_DOC = 'stripeInvoices/in_test_0001';
const refundObjects = (type: string) =>
  type.startsWith('refund.') || type === 'charge.refund.updated'
    ? { id: 're_test_0001' }
    : { id: type.startsWith('charge.dispute') ? 'dp_test_0001' : 'ch_test_0001' };

describe('function kit webhook wiring', () => {
  it('handles exactly the event types of the five handler groups', () => {
    const types = Object.keys(webhookHandlers(key, createFakeDb(), false)).sort();
    const expected = [...SUBSCRIPTION, ...INVOICE, ...PAYMENT, ...REFUND, ...DISPUTE, ENTITLEMENT];
    expected.push(CUSTOMER_DELETED);
    expect(types).toEqual(expected.sort());
  });

  it('reaches both the subscription and the invoice handlers once for a paid invoice', async () => {
    const { send, calls, records, handle } = setup();
    const first = await send('invoice.paid', {
      id: 'in_test_0001',
      parent: { subscription_details: { subscription: 'sub_test_0001' } },
      subscription: 'sub_test_0001',
    });
    expect(first.body).toMatchObject({ outcome: 'applied' });
    expect([...calls].sort()).toEqual(['invoice in_test_0001', 'subscription sub_test_0001']);
    expect(records().sort()).toEqual([INVOICE_DOC, 'stripeSubscriptions/sub_test_0001']);
    await handle(first.request, first.response);
    expect(first.response.body).toMatchObject({ duplicate: true });
    expect(calls).toHaveLength(2);
  });

  it.each([
    ['customer.subscription.updated', { id: 'sub_test_0001' }, 'stripeSubscriptions/sub_test_0001'],
    ['payment_intent.succeeded', { id: 'pi_test_0001' }, PAYMENT_DOC],
    [ENTITLEMENT, { customer: 'cus_test_1' }, 'stripeEntitlements/user_test_1'],
  ])('writes the record of %s', async (type, object, path) => {
    const { send, records } = setup();
    expect((await send(type, object)).body).toMatchObject({ outcome: 'applied' });
    expect(records()).toEqual([path]);
  });

  it.each([...REFUND, ...DISPUTE])(
    'flags a payment record for %s and nothing else',
    async (type) => {
      const { db, send, records } = setup();
      db.docs.set(PAYMENT_DOC, { firebaseUid: 'user_test_1' });
      expect((await send(type, refundObjects(type))).body).toMatchObject({ outcome: 'applied' });
      const flag = type.startsWith('charge.dispute') ? 'disputed' : 'refunded';
      expect(db.docs.get(PAYMENT_DOC)).toMatchObject({ [flag]: true });
      expect(records()).toEqual([PAYMENT_DOC]);
    },
  );

  it.each([...REFUND, ...DISPUTE])(
    'flags a subscription invoice record for %s and nothing else',
    async (type) => {
      const { db, send, records } = setup({ paymentUid: undefined });
      db.docs.set(INVOICE_DOC, { firebaseUid: 'user_test_1' });
      expect((await send(type, refundObjects(type))).body).toMatchObject({ outcome: 'applied' });
      const flag = type.startsWith('charge.dispute') ? 'disputed' : 'refunded';
      expect(db.docs.get(INVOICE_DOC)).toMatchObject({ [flag]: true });
      expect(records()).toEqual([INVOICE_DOC]);
    },
  );

  it('writes nothing for a user that the erasure of the app marked, with the same key', async () => {
    const { db, send, records } = setup();
    const erased = createFirestoreErasedStore(db, { key: settings.erasedMarkKey });
    await erased.mark('user_test_1');
    const before = records();
    const answer = await send('customer.subscription.deleted', { id: 'sub_test_0001' });
    expect(answer.body).toMatchObject({ outcome: 'skipped' });
    expect(records()).toEqual(before);
  });

  it('skips a refund with no user id and writes nothing', async () => {
    const { send, records } = setup({ paymentUid: undefined, invoiceUid: undefined });
    const answer = await send('charge.refunded', { id: 'ch_test_0001' });
    expect(answer.body).toMatchObject({ outcome: 'skipped' });
    expect(records()).toEqual([]);
  });

  it('fails the delivery while the record to flag is missing and the payment is recent, so it is sent again', async () => {
    const { db, send } = setup({ paymentCreated: Math.floor(Date.now() / 1000) - 60 });
    expect((await send('charge.refunded', { id: 'ch_test_0001' })).status).toBe(500);
    expect([...db.docs.keys()]).toEqual([]);
  });

  it('skips the event, with no record written, when the invoice record is missing and the invoice is old', async () => {
    const { send, records } = setup({ paymentUid: undefined });
    expect((await send('charge.refunded', { id: 'ch_test_0001' })).body).toMatchObject({
      outcome: 'skipped',
    });
    expect(records()).toEqual([]);
  });

  it('writes the payment record from the fetched payment and flags it when the payment is old and its record is missing', async () => {
    const { db, send } = setup();
    expect((await send('charge.refunded', { id: 'ch_test_0001' })).body).toMatchObject({
      outcome: 'applied',
    });
    expect(db.docs.get(PAYMENT_DOC)).toMatchObject({
      status: 'succeeded',
      firebaseUid: 'user_test_1',
      refunded: true,
    });
  });

  it('writes nothing for a live event or a live object under a test key', async () => {
    const live = setup();
    await live.send('payment_intent.succeeded', { id: 'pi_test_0001' }, { livemode: true });
    expect([...live.db.docs.keys()]).toEqual([]);
    expect(live.calls).toEqual([]);
    const object = setup({ livemode: true });
    const answer = await object.send('payment_intent.succeeded', { id: 'pi_test_0001' });
    expect(answer.body).toMatchObject({ outcome: 'skipped' });
    expect(object.records()).toEqual([]);
  });
});

describe('function kit webhook clients', () => {
  const otherKey = ['sk', 'test', 'y'.repeat(24)].join('_');
  const GROUPS = ['subscriptions', 'invoices', 'payments', 'flags', 'entitlements'] as const;

  /** The fake clients, with a note of each client made: its group and its key. */
  function counted() {
    const { clients } = createFakeClients();
    const made: string[] = [];
    const note = <Client>(group: string, make: (apiKey: unknown) => Client) => {
      return (apiKey: unknown): Client => {
        made.push(`${group} ${String(apiKey)}`);
        return make(apiKey);
      };
    };
    const factories: KitClients = {
      subscriptions: note('subscriptions', clients.subscriptions),
      invoices: note('invoices', clients.invoices),
      payments: note('payments', clients.payments),
      flags: note('flags', clients.flags),
      entitlements: note('entitlements', clients.entitlements),
    };
    return { factories, made };
  }
  const oneSet = (apiKey: string) => GROUPS.map((group) => `${group} ${apiKey}`);

  it('makes one set of clients for two requests with the same settings', () => {
    const { factories, made } = counted();
    webhookFunction(settings, createFakeDb(), factories);
    webhookFunction({ ...settings }, createFakeDb(), factories);
    expect(made).toEqual(oneSet(key));
  });

  it('makes a new set when the API key changes, and keeps only the latest', () => {
    const { factories, made } = counted();
    for (const apiKey of [key, otherKey, otherKey, key]) {
      webhookFunction({ ...settings, apiKey }, createFakeDb(), factories);
    }
    expect(made).toEqual([...oneSet(key), ...oneSet(otherKey), ...oneSet(key)]);
  });

  it('keeps no half-made set when a client cannot be made', () => {
    const { factories, made } = counted();
    let broken = true;
    const flaky: KitClients = {
      ...factories,
      flags: (apiKey) => {
        if (broken) throw new Error('made-up failure');
        return factories.flags(apiKey);
      },
    };
    expect(() => webhookFunction(settings, createFakeDb(), flaky)).toThrow('made-up failure');
    broken = false;
    made.length = 0;
    webhookFunction(settings, createFakeDb(), flaky);
    expect(made).toEqual(oneSet(key));
  });
});
