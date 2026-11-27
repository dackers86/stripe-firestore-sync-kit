// A customer deleted while an earlier event of theirs is still being processed: the record must not stay as that of a live customer.
import { describe, expect, it } from 'vitest';
import { createFirestoreCustomerRecordStore } from '../src/customers/firestore-record-store.js';
import { createCustomerRecordHandlers } from '../src/customers/handlers.js';
import type { WebhookEvent } from '../src/webhook/handler.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';

const CUSTOMER = 'cus_race1';
const gone = () =>
  Object.assign(new Error('No such customer'), { code: 'resource_missing', statusCode: 404 });
const event = (type: string): WebhookEvent => ({
  id: `evt_${type.replaceAll('.', '_')}`,
  type,
  livemode: false,
  data: { object: { id: CUSTOMER, object: 'customer' } },
});

function setup() {
  const db = createFakePaymentDb();
  let time = 1_000;
  const state = { deleted: false, vanished: false, retrieves: 0 };
  /** Runs while the first tax ID list is answered: after the customer was read, before the record is written. */
  const during: { run?: () => Promise<unknown> } = {};
  const handlers = createCustomerRecordHandlers({
    erased: false,
    stripe: {
      customers: {
        retrieve: () => {
          state.retrieves += 1;
          if (state.vanished) return Promise.reject(gone());
          return Promise.resolve(
            state.deleted
              ? { id: CUSTOMER, deleted: true }
              : {
                  id: CUSTOMER,
                  livemode: false,
                  created: 1,
                  metadata: { firebaseUid: 'user_1' },
                  tax_exempt: 'none',
                },
          );
        },
      },
      taxIds: {
        list: async () => {
          const run = during.run;
          delete during.run;
          await run?.();
          return { data: [], hasMore: false };
        },
      },
    },
    customers: createFirestoreCustomerRecordStore(db),
    now: () => (time += 1),
  });
  const handle = (type: string) => {
    const handler = handlers[type];
    if (handler === undefined) throw new Error(`no handler for ${type}`);
    return handler(event(type));
  };
  const record = () => db.docs.get(`stripeCustomerRecords/${CUSTOMER}`);
  return { state, during, handle, record };
}

describe('a customer deleted while an earlier event is processed', () => {
  it.each(['customer.created', 'customer.updated'])(
    'does not stay a live record when the deletion is handled before the write of %s',
    async (type) => {
      const t = setup();
      let deletion: unknown;
      t.during.run = async () => {
        t.state.deleted = true;
        deletion = await t.handle('customer.deleted');
      };
      await t.handle(type);
      expect(deletion).toEqual({ skipped: 'unknown_customer' }); // there was no record to mark yet
      expect(t.record()).toMatchObject({ deleted: true, firebaseUid: 'user_1', taxExempt: null });
    },
  );

  it('is marked too when Stripe no longer has the customer at all', async () => {
    const t = setup();
    t.during.run = () => {
      t.state.vanished = true;
      return Promise.resolve();
    };
    await t.handle('customer.updated');
    expect(t.record()).toMatchObject({ deleted: true });
  });

  it('reads the customer once more after writing, and leaves a live customer as it was written', async () => {
    const t = setup();
    expect(await t.handle('customer.updated')).toBeUndefined();
    expect(t.state.retrieves).toBe(2);
    expect(t.record()).toMatchObject({ deleted: false, taxExempt: 'none' });
  });
});
