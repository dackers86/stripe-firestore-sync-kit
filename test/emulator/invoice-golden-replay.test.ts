import { describe, expect, it } from 'vitest';
import { createInvoiceHandlers } from '../../src/invoices/handlers.js';
import { createFirestoreInvoiceStore } from '../../src/invoices/firestore-invoice-store.js';
import type { InvoiceObject } from '../../src/invoices/types.js';
import { createFirestoreEventStore } from '../../src/webhook/firestore-store.js';
import { createWebhookHandler } from '../../src/webhook/handler.js';
import { golden, signedRequest, type GoldenEvent } from '../support/golden.js';
import { FAKE_SECRET } from '../support/sign.js';
import { emulatorDb, uniqueCollection } from './support.js';

const NOW_MS = Date.parse('2026-11-19T12:00:00Z');
const NOW_S = Math.floor(NOW_MS / 1000);

const invoice = (status: string, paid = 0): InvoiceObject => ({
  id: 'in_test_0001',
  status,
  amount_due: 1000,
  amount_paid: paid,
  currency: 'gbp',
  livemode: false,
  created: 1_798_790_000,
  customer: 'cus_test_0001',
  subscription: 'sub_test_0001',
  subscription_metadata: { firebaseUid: 'user_test_1' },
});
/** The preview of the next invoice: no id of its own. */
const preview = (): InvoiceObject => ({ ...invoice('draft'), id: 'in_test_preview' });

/** The whole path on the emulator with the real handlers: signed delivery, webhook handler, Firestore event record, a fetch from a fake Stripe, the Firestore invoice document. */
function rig(world: { invoice?: InvoiceObject } = {}) {
  const state = { invoice: world.invoice ?? invoice('open') };
  const db = emulatorDb();
  const events = uniqueCollection('golden_events');
  const invoices = uniqueCollection('golden_invoices');
  const calls = { retrieve: 0, preview: 0 };
  let tick = 1000;
  const handle = createWebhookHandler({
    endpointSecret: FAKE_SECRET,
    store: createFirestoreEventStore(db, { collection: events }),
    now: () => NOW_MS,
    handlers: createInvoiceHandlers({
      erased: false,
      stripe: {
        invoices: {
          retrieve: () => {
            calls.retrieve += 1;
            return Promise.resolve(state.invoice);
          },
          createPreview: () => {
            calls.preview += 1;
            return Promise.resolve(preview());
          },
        },
      },
      invoices: createFirestoreInvoiceStore(db, { collection: invoices }),
      now: () => (tick += 1),
    }),
  });
  const read = async (id: string) => (await db.collection(invoices).doc(id).get()).data();
  return {
    state,
    calls,
    deliver: (event: GoldenEvent) => handle(signedRequest(event, NOW_S)),
    send: (request: Parameters<typeof handle>[0]) => handle(request),
    invoice: () => read('in_test_0001'),
    upcoming: () => read('upcoming_sub_test_0001'),
    count: async () => (await db.collection(invoices).get()).size,
    recorded: async () => (await db.collection(events).get()).size,
    isRecorded: async (id: string) => (await db.collection(events).doc(id).get()).exists,
  };
}

/** Each fetched invoice event, the invoice as Stripe has it when fetched, and the document the kit then holds. */
const INVOICE_EVENTS = [
  [
    'invoice.paid',
    invoice('paid', 1000),
    { status: 'paid', amountPaid: 1000, paymentActionRequired: false },
  ],
  [
    'invoice.payment_failed',
    invoice('open'),
    { status: 'open', amountPaid: 0, paymentActionRequired: false },
  ],
  [
    'invoice.finalized',
    invoice('open'),
    { status: 'open', amountPaid: 0, paymentActionRequired: false },
  ],
  [
    'invoice.voided',
    invoice('void'),
    { status: 'void', amountPaid: 0, paymentActionRequired: false },
  ],
  [
    'invoice.marked_uncollectible',
    invoice('uncollectible'),
    { status: 'uncollectible', amountPaid: 0, paymentActionRequired: false },
  ],
  [
    'invoice.payment_action_required',
    invoice('open'),
    { status: 'open', amountPaid: 0, paymentActionRequired: true },
  ],
] as const;
const ALL_TYPES = [...INVOICE_EVENTS.map(([type]) => type), 'invoice.upcoming'] as const;

describe('invoice golden events replayed on the Firestore emulator', () => {
  it.each(INVOICE_EVENTS)(
    '%s writes the invoice document Stripe describes, once',
    async (type, stripe, expected) => {
      const r = rig({ invoice: stripe });
      expect((await r.deliver(golden(type))).status).toBe(200);
      expect(await r.invoice()).toMatchObject({
        amountDue: 1000,
        currency: 'gbp',
        firebaseUid: 'user_test_1',
        customerId: 'cus_test_0001',
        subscriptionId: 'sub_test_0001',
        ...expected,
      });
      expect(await r.count()).toBe(1);
      expect(await r.recorded()).toBe(1);
    },
  );

  it('invoice.upcoming stores the preview of the next invoice under upcoming_<subscription id> and fetches no invoice by id', async () => {
    const r = rig();
    expect((await r.deliver(golden('invoice.upcoming'))).status).toBe(200);
    expect(await r.upcoming()).toMatchObject({
      status: 'upcoming',
      amountDue: 1000,
      firebaseUid: 'user_test_1',
      subscriptionId: 'sub_test_0001',
    });
    expect(await r.invoice()).toBeUndefined();
    expect(r.calls).toEqual({ retrieve: 0, preview: 1 });
    expect(await r.count()).toBe(1);
  });

  it('the body of an event is never trusted: an invoice.paid event while Stripe says the invoice is open stores open', async () => {
    const r = rig({ invoice: invoice('open') });
    await r.deliver(golden('invoice.paid'));
    expect(await r.invoice()).toMatchObject({ status: 'open', amountPaid: 0 });
  });

  it('the action-required flag follows the last write, and a paid invoice is not reopened by a later finalized event', async () => {
    const r = rig({ invoice: invoice('open') });
    await r.deliver(golden('invoice.payment_action_required'));
    expect(await r.invoice()).toMatchObject({ paymentActionRequired: true });
    r.state.invoice = invoice('paid', 1000);
    await r.deliver(golden('invoice.paid'));
    expect(await r.invoice()).toMatchObject({ status: 'paid', paymentActionRequired: false });
    r.state.invoice = invoice('open'); // a stale read that finishes last
    await r.deliver(golden('invoice.finalized'));
    expect(await r.invoice()).toMatchObject({ status: 'paid', amountPaid: 1000 });
    expect(await r.recorded()).toBe(3);
  });

  it('duplicate delivery: the second is answered as a duplicate, changes nothing and does not fetch again', async () => {
    const r = rig({ invoice: invoice('open') });
    const event = golden('invoice.finalized');
    await r.deliver(event);
    r.state.invoice = invoice('void');
    expect((await r.deliver(event)).status).toBe(200);
    expect(await r.invoice()).toMatchObject({ status: 'open' });
    expect(r.calls.retrieve).toBe(1);
    expect(await r.recorded()).toBe(1);
  });

  it('bad signatures: a wrong secret, a tampered body, an old signing time and a missing header are refused with nothing fetched, written or recorded', async () => {
    const r = rig();
    for (const type of ALL_TYPES) {
      const event = golden(type);
      const good = signedRequest(event, NOW_S);
      for (const request of [
        signedRequest(event, NOW_S, `${FAKE_SECRET}x`),
        { ...good, rawBody: event.body.replace('user_test_1', 'user_test_2') },
        signedRequest(event, NOW_S - 100_000),
        { ...good, headers: {} },
      ]) {
        expect((await r.send(request)).status, type).toBe(400);
      }
    }
    expect(r.calls).toEqual({ retrieve: 0, preview: 0 });
    expect(await r.count()).toBe(0);
    expect(await r.recorded()).toBe(0);
    const event = golden('invoice.finalized');
    expect((await r.send(signedRequest(event, NOW_S))).status).toBe(200);
    expect(await r.isRecorded(event.id)).toBe(true);
  });
});
