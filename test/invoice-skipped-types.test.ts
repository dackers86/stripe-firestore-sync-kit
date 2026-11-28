import { describe, expect, it } from 'vitest';
import { createInvoiceHandlers } from '../src/invoices/handlers.js';
import {
  createWebhookHandler,
  type LogEntry,
  type WebhookRequest,
} from '../src/webhook/handler.js';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { FAKE_SECRET, eventBody, header } from './support/sign.js';

// These invoice event types are recorded as skipped on purpose: the kit has no record for them (see the invoice concept page).
const SKIPPED_TYPES = [
  'invoice.overdue',
  'invoice.overpaid',
  'invoice.will_be_due',
  'invoice.payment_attempt_required',
  'invoice.finalization_failed',
  'invoice_payment.paid',
] as const;

const NOW_MS = Date.parse('2026-11-19T12:00:00Z');
const NOW_S = Math.floor(NOW_MS / 1000);

// The real invoice handler set, with fake Stripe and store objects: the handler set's keys are what the webhook handles.
const handlers = createInvoiceHandlers({
  erased: false,
  stripe: { invoices: { retrieve: () => Promise.resolve(null) } },
  invoices: { revision: () => Promise.resolve('absent'), apply: () => Promise.resolve(undefined) },
} as never);

describe('invoice event types the kit records as skipped', () => {
  it('are not in the invoice handler set', () => {
    for (const type of SKIPPED_TYPES) expect(Object.keys(handlers)).not.toContain(type);
  });

  it.each(SKIPPED_TYPES)(
    'answers %s with 200, records it as skipped and logs it as skipped',
    async (type) => {
      const store = createMemoryEventStore();
      const logs: LogEntry[] = [];
      const handle = createWebhookHandler({
        endpointSecret: FAKE_SECRET,
        store,
        handlers,
        now: () => NOW_MS,
        log: (e) => logs.push(e),
      });
      const body = eventBody({ id: `evt_skip_${type.replace(/\W/g, '_')}`, type });
      const request: WebhookRequest = {
        method: 'POST',
        headers: { 'stripe-signature': header(FAKE_SECRET, NOW_S, body) },
        rawBody: body,
      };
      expect(await handle(request)).toEqual({
        status: 200,
        body: { received: true, outcome: 'skipped' },
      });
      expect(store.get(`evt_skip_${type.replace(/\W/g, '_')}`)?.outcome).toBe('skipped');
      expect(logs.some((l) => l.code === 'skipped' && l.type === type)).toBe(true);
    },
  );
});
