import { describe, expect, it } from 'vitest';
import { createCustomerRecordHandlers } from '../src/customers/handlers.js';
import {
  createWebhookHandler,
  type LogEntry,
  type WebhookRequest,
} from '../src/webhook/handler.js';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { FAKE_SECRET, eventBody, header } from './support/sign.js';

// These customer discount event types are recorded as skipped on purpose: the kit keeps no record of a discount (see the customer records page).
const SKIPPED_TYPES = [
  'customer.discount.created',
  'customer.discount.updated',
  'customer.discount.deleted',
] as const;

const NOW_MS = Date.parse('2026-11-26T12:00:00Z');
const NOW_S = Math.floor(NOW_MS / 1000);

// The real customer record handler set, with a fake Stripe client and store: the set's keys are what the webhook handles.
const handlers = createCustomerRecordHandlers({
  erased: false,
  stripe: {
    customers: { retrieve: () => Promise.resolve(null) },
    taxIds: { list: () => Promise.resolve({ data: [] }) },
  },
  customers: {
    revision: () => Promise.resolve('absent'),
    apply: () => Promise.resolve(undefined),
    markDeleted: () => Promise.resolve(undefined),
    applyTaxIds: () => Promise.resolve(undefined),
  },
} as never);

describe('customer discount event types the kit records as skipped', () => {
  it('are not in the customer record handler set', () => {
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
      const id = `evt_skip_${type.replace(/\W/g, '_')}`;
      const body = eventBody({ id, type });
      const request: WebhookRequest = {
        method: 'POST',
        headers: { 'stripe-signature': header(FAKE_SECRET, NOW_S, body) },
        rawBody: body,
      };
      expect(await handle(request)).toEqual({
        status: 200,
        body: { received: true, outcome: 'skipped' },
      });
      expect(store.get(id)?.outcome).toBe('skipped');
      expect(logs.some((l) => l.code === 'skipped' && l.type === type)).toBe(true);
    },
  );
});
