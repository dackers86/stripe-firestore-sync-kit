import { describe, expect, it } from 'vitest';
import {
  createEventWorker,
  createMemoryEventLedger,
  type EventLedger,
  type LogEntry,
  type QueuedEvent,
} from '../src/index.js';
import { createCustomerRecordHandlers } from '../src/customers/handlers.js';
import { createFirestoreCustomerRecordStore } from '../src/customers/firestore-record-store.js';
import { createEntitlementHandlers } from '../src/entitlements/handlers.js';
import { createFirestoreEntitlementStore } from '../src/entitlements/firestore-entitlement-store.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';

const NOW_MS = Date.parse('2026-11-20T12:00:00Z');

/** What the Stripe SDK throws for a customer that no longer exists (a 404 `resource_missing`). */
class FakeStripeError extends Error {
  constructor(
    readonly code: string | undefined,
    readonly statusCode: number | undefined,
    message = 'No such customer: cus_test_0001 (secret detail)',
  ) {
    super(message);
    this.name = 'StripeInvalidRequestError';
  }
}
const gone = () => new FakeStripeError('resource_missing', 404);
const transient = () => {
  const e = new FakeStripeError(undefined, 503, 'upstream cus_test_0001 unavailable');
  e.name = 'StripeAPIError';
  return e;
};

const activeCustomer = {
  id: 'cus_test_0001',
  livemode: false,
  created: 1_798_765_000,
  metadata: { firebaseUid: 'user_test_1' },
  tax_exempt: 'none',
};

function job(type: string, id = 'evt_test_gone1'): QueuedEvent {
  return {
    event: {
      id,
      type,
      livemode: false,
      api_version: '2026-01-28.clover',
      created: 1_798_765_000,
      data: { object: { id: 'cus_test_0001', object: 'customer', customer: 'cus_test_0001' } },
    },
  } as unknown as QueuedEvent;
}

const reserve = (ledger: EventLedger, type: string) =>
  ledger.reserve({
    id: 'evt_test_gone1',
    type,
    receivedAt: new Date(NOW_MS).toISOString(),
    expiresAt: new Date(NOW_MS + 86_400_000).toISOString(),
  });

function queuedWorker(handlers: ReturnType<typeof createCustomerRecordHandlers>) {
  const ledger = createMemoryEventLedger();
  const logs: LogEntry[] = [];
  const worker = createEventWorker({ ledger, handlers, log: (e) => logs.push(e) });
  return { ledger, logs, worker };
}

function customerHandlers(listError: Error) {
  return createCustomerRecordHandlers({
    erased: false,
    stripe: {
      customers: { retrieve: () => Promise.resolve(activeCustomer) },
      taxIds: { list: () => Promise.reject(listError) },
    },
    customers: createFirestoreCustomerRecordStore(createFakePaymentDb()),
    now: () => NOW_MS,
  });
}

describe('an object Stripe has already deleted, in the queued flow', () => {
  it.each(['customer.updated', 'customer.tax_id.updated'])(
    'finishes %s as skipped: customer_gone when the tax ID list says resource_missing',
    async (type) => {
      const t = queuedWorker(customerHandlers(gone()));
      await reserve(t.ledger, type);
      const e = job(type);
      expect(await t.worker(e)).toEqual({
        status: 'done',
        outcome: 'skipped',
        reason: 'customer_gone',
      });
      expect(await t.ledger.status('evt_test_gone1')).toBe('skipped');
    },
  );

  it('finishes the entitlement summary as skipped: customer_gone', async () => {
    const handlers = createEntitlementHandlers({
      erased: false,
      stripe: {
        customers: { retrieve: () => Promise.resolve(activeCustomer) },
        entitlements: { listActive: () => Promise.reject(gone()) },
      },
      entitlements: createFirestoreEntitlementStore(createFakePaymentDb()),
      now: () => NOW_MS,
    });
    const t = queuedWorker(handlers);
    const type = 'entitlements.active_entitlement_summary.updated';
    await reserve(t.ledger, type);
    expect(await t.worker(job(type))).toEqual({
      status: 'done',
      outcome: 'skipped',
      reason: 'customer_gone',
    });
  });

  it('finishes as skipped when the customer fetch itself says resource_missing', async () => {
    const handlers = createCustomerRecordHandlers({
      erased: false,
      stripe: { customers: { retrieve: () => Promise.reject(gone()) } },
      customers: createFirestoreCustomerRecordStore(createFakePaymentDb()),
    });
    const t = queuedWorker(handlers);
    await reserve(t.ledger, 'customer.updated');
    expect(await t.worker(job('customer.updated'))).toMatchObject({
      outcome: 'skipped',
      reason: 'customer_gone',
    });
  });

  it('still fails and leaves the record queued for a transient error, logging only the error class', async () => {
    const t = queuedWorker(customerHandlers(transient()));
    await reserve(t.ledger, 'customer.updated');
    await expect(t.worker(job('customer.updated'))).rejects.toThrow('processing_failed');
    expect(await t.ledger.status('evt_test_gone1')).toBe('queued');
    const failed = t.logs.find((l) => l.code === 'processing_failed');
    expect(failed).toMatchObject({ errorClass: 'StripeAPIError', eventId: 'evt_test_gone1' });
    expect(JSON.stringify(t.logs)).not.toMatch(/unavailable|secret detail/);
  });

  it('does not treat another 404-like error without resource_missing as gone', async () => {
    const t = queuedWorker(customerHandlers(new FakeStripeError('endpoint_missing', 404)));
    await reserve(t.ledger, 'customer.updated');
    await expect(t.worker(job('customer.updated'))).rejects.toThrow('processing_failed');
    expect(await t.ledger.status('evt_test_gone1')).toBe('queued');
  });

  it('logs the error code too (a short plain code or a small number), and nothing else of the error', async () => {
    const cases: [unknown, string | undefined][] = [
      ['resource-exhausted', 'resource-exhausted'],
      [10, '10'],
      ['has spaces and cus_test_0001', undefined],
      ['x'.repeat(80), undefined],
      [{ nested: 'object' }, undefined],
      [undefined, undefined],
    ];
    for (const [code, expected] of cases) {
      const error = Object.assign(new Error('secret detail cus_test_0001'), { code });
      const t = queuedWorker(customerHandlers(error));
      await t.ledger.reserve({
        id: 'evt_test_gone1',
        type: 'customer.updated',
        receivedAt: new Date(NOW_MS).toISOString(),
        expiresAt: new Date(NOW_MS + 86_400_000).toISOString(),
      });
      await expect(t.worker(job('customer.updated'))).rejects.toThrow('processing_failed');
      const failed = t.logs.find((l) => l.code === 'processing_failed');
      expect(failed?.errorCode, String(code)).toBe(expected);
      expect(JSON.stringify(t.logs)).not.toMatch(/secret detail|cus_test_0001 /);
    }
  });
});
