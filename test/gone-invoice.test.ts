import { describe, expect, it } from 'vitest';
import {
  createEventWorker,
  createMemoryEventLedger,
  type EventLedger,
  type LogEntry,
  type QueuedEvent,
} from '../src/index.js';
import { createInvoiceHandlers } from '../src/invoices/handlers.js';
import { createFirestoreInvoiceStore } from '../src/invoices/firestore-invoice-store.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';

const NOW_MS = Date.parse('2026-11-20T12:00:00Z');

/** What the Stripe SDK throws for an object that does not exist (a 404 `resource_missing`). */
class FakeStripeError extends Error {
  constructor(
    readonly code: string | undefined,
    readonly statusCode: number | undefined,
    message = 'No such invoice: in_test_0001 (secret detail)',
    name = 'StripeInvalidRequestError',
  ) {
    super(message);
    this.name = name;
  }
}
const gone = () => new FakeStripeError('resource_missing', 404);

const reserve = (ledger: EventLedger, type: string) =>
  ledger.reserve({
    id: 'evt_test_gone1',
    type,
    receivedAt: new Date(NOW_MS).toISOString(),
    expiresAt: new Date(NOW_MS + 86_400_000).toISOString(),
  });

const job = (type: string, object: Record<string, unknown>): QueuedEvent =>
  ({
    event: {
      id: 'evt_test_gone1',
      type,
      livemode: false,
      api_version: '2026-11-18.endive',
      created: 1_798_765_000,
      data: { object },
    },
  }) as unknown as QueuedEvent;

function setup(error: Error) {
  const handlers = createInvoiceHandlers({
    erased: false,
    stripe: {
      invoices: {
        retrieve: () => Promise.reject(error),
        createPreview: () => Promise.reject(error),
      },
    },
    invoices: createFirestoreInvoiceStore(createFakePaymentDb()),
    now: () => NOW_MS,
  });
  const ledger = createMemoryEventLedger();
  const logs: LogEntry[] = [];
  const worker = createEventWorker({ ledger, handlers, log: (e) => logs.push(e) });
  return { ledger, logs, worker };
}

describe('an invoice or subscription Stripe no longer has, in the queued flow', () => {
  it('finishes an invoice event as skipped: invoice_gone when the invoice fetch says resource_missing', async () => {
    const t = setup(gone());
    await reserve(t.ledger, 'invoice.finalized');
    expect(await t.worker(job('invoice.finalized', { id: 'in_test_0001' }))).toEqual({
      status: 'done',
      outcome: 'skipped',
      reason: 'invoice_gone',
    });
    expect(await t.ledger.status('evt_test_gone1')).toBe('skipped');
  });

  it('finishes invoice.upcoming as skipped: subscription_gone when the preview says resource_missing', async () => {
    const t = setup(gone());
    await reserve(t.ledger, 'invoice.upcoming');
    expect(await t.worker(job('invoice.upcoming', { subscription: 'sub_test_0001' }))).toEqual({
      status: 'done',
      outcome: 'skipped',
      reason: 'subscription_gone',
    });
  });

  it.each([404, 400])(
    'finishes invoice.upcoming as skipped: no_upcoming_invoice when the preview says invoice_upcoming_none (%i)',
    async (status) => {
      const t = setup(new FakeStripeError('invoice_upcoming_none', status));
      await reserve(t.ledger, 'invoice.upcoming');
      expect(await t.worker(job('invoice.upcoming', { subscription: 'sub_test_0001' }))).toEqual({
        status: 'done',
        outcome: 'skipped',
        reason: 'no_upcoming_invoice',
      });
      expect(await t.ledger.status('evt_test_gone1')).toBe('skipped');
      expect(t.logs.find((l) => l.code === 'processing_failed')).toBeUndefined();
    },
  );

  it('does not take invoice_upcoming_none as a skip for an invoice event', async () => {
    const t = setup(new FakeStripeError('invoice_upcoming_none', 404));
    await reserve(t.ledger, 'invoice.finalized');
    await expect(t.worker(job('invoice.finalized', { id: 'in_test_0001' }))).rejects.toThrow(
      'processing_failed',
    );
  });

  it('still retries a preview that fails for another reason', async () => {
    const t = setup(new FakeStripeError(undefined, 503, 'upstream down', 'StripeAPIError'));
    await reserve(t.ledger, 'invoice.upcoming');
    await expect(
      t.worker(job('invoice.upcoming', { subscription: 'sub_test_0001' })),
    ).rejects.toThrow('processing_failed');
    expect(await t.ledger.status('evt_test_gone1')).toBe('queued');
  });

  it('still fails and stays queued for a transient error, logging only the class', async () => {
    const t = setup(
      new FakeStripeError(undefined, 503, 'upstream in_test_0001 down', 'StripeAPIError'),
    );
    await reserve(t.ledger, 'invoice.finalized');
    await expect(t.worker(job('invoice.finalized', { id: 'in_test_0001' }))).rejects.toThrow(
      'processing_failed',
    );
    expect(await t.ledger.status('evt_test_gone1')).toBe('queued');
    expect(t.logs.find((l) => l.code === 'processing_failed')).toMatchObject({
      errorClass: 'StripeAPIError',
    });
    expect(JSON.stringify(t.logs)).not.toMatch(/down|secret detail/);
  });

  it('does not treat a 404 with another code as gone', async () => {
    const t = setup(new FakeStripeError('endpoint_missing', 404));
    await reserve(t.ledger, 'invoice.finalized');
    await expect(t.worker(job('invoice.finalized', { id: 'in_test_0001' }))).rejects.toThrow(
      'processing_failed',
    );
    expect(await t.ledger.status('evt_test_gone1')).toBe('queued');
  });
});
