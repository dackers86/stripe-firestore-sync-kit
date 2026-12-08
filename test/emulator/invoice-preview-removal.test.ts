import { describe, expect, it } from 'vitest';
import { createInvoiceHandlers } from '../../src/invoices/handlers.js';
import { createFirestoreInvoiceStore } from '../../src/invoices/firestore-invoice-store.js';
import type { InvoiceObject } from '../../src/invoices/types.js';
import type { WebhookEvent } from '../../src/webhook/handler.js';
import { emulatorDb, uniqueCollection } from './support.js';

const DOC = 'upcoming_sub_test_1';
const event: WebhookEvent = {
  id: 'evt_test_1',
  type: 'invoice.upcoming',
  livemode: false,
  data: { object: { object: 'invoice', subscription: 'sub_test_1' } },
};
const noUpcoming = (): Error =>
  Object.assign(new Error('No upcoming invoices for customer'), {
    code: 'invoice_upcoming_none',
    statusCode: 404,
  });
const preview = (amount: number): InvoiceObject => ({
  id: 'upcoming_in_test_1',
  status: 'draft',
  amount_due: amount,
  amount_paid: 0,
  currency: 'eur',
  livemode: false,
  created: 1,
  customer: 'cus_test_1',
  subscription: 'sub_test_1',
  subscription_metadata: { firebaseUid: 'user_test_1' },
});

/** Handlers on the emulator whose preview answers `next`; `during` runs once while a fetch is on its way back. */
function world() {
  const db = emulatorDb();
  const collection = uniqueCollection('previews');
  const state: { next: InvoiceObject | Error; during?: () => Promise<unknown> } = {
    next: preview(100),
  };
  const send = () =>
    createInvoiceHandlers({
      erased: false,
      invoices: createFirestoreInvoiceStore(db, { collection }),
      stripe: {
        invoices: {
          retrieve: () => Promise.reject(new Error('not used')),
          createPreview: async () => {
            const seen = state.next;
            const during = state.during;
            delete state.during;
            await during?.();
            if (seen instanceof Error) throw seen;
            return seen;
          },
        },
      },
    })['invoice.upcoming']?.(event);
  const stored = async () => (await db.collection(collection).doc(DOC).get()).data();
  return { state, send, stored };
}

describe('the upcoming preview on the emulator', () => {
  it('is removed when Stripe has no next invoice, and a later preview is written again', async () => {
    const t = world();
    await t.send();
    expect(await t.stored()).toMatchObject({ status: 'upcoming', amountDue: 100 });
    t.state.next = noUpcoming();
    await t.send();
    expect(await t.stored()).toBeUndefined();
    t.state.next = preview(300);
    await t.send();
    expect(await t.stored()).toMatchObject({ amountDue: 300 });
  }, 30_000);

  it('is not removed by an event whose fetch began before a later preview was written', async () => {
    const t = world();
    await t.send();
    t.state.next = noUpcoming();
    t.state.during = async () => {
      t.state.next = preview(200);
      await t.send();
    };
    await t.send();
    expect(await t.stored()).toMatchObject({ amountDue: 200 });
  }, 30_000);

  it('is not brought back by a preview fetched before the removal', async () => {
    const t = world();
    await t.send();
    t.state.next = preview(50);
    t.state.during = async () => {
      t.state.next = noUpcoming();
      await t.send();
    };
    await t.send();
    expect(await t.stored()).toBeUndefined();
  }, 30_000);
});
