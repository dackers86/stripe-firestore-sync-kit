import { describe, expect, it } from 'vitest';
import {
  createWebhookHandler,
  type LogEntry,
  type WebhookRequest,
} from '../src/webhook/handler.js';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { FAKE_SECRET, eventBody, header } from './support/sign.js';

// These credit note event types are recorded as skipped on purpose: the kit has no record for them (see the data model page).
const SKIPPED_TYPES = ['credit_note.created', 'credit_note.updated', 'credit_note.voided'] as const;

const NOW_MS = Date.parse('2026-11-26T12:00:00Z');
const NOW_S = Math.floor(NOW_MS / 1000);

describe('credit note event types the kit records as skipped', () => {
  it.each(SKIPPED_TYPES)(
    'answers %s with 200, records it as skipped and logs it as skipped',
    async (type) => {
      const store = createMemoryEventStore();
      const logs: LogEntry[] = [];
      // No handler is registered for these types: the webhook records every type without one as skipped.
      const handle = createWebhookHandler({
        endpointSecret: FAKE_SECRET,
        store,
        handlers: {},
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
