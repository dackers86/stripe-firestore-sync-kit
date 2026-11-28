import { describe, expect, it } from 'vitest';
import { createSubscriptionHandlers } from '../src/subscriptions/sync.js';
import {
  createWebhookHandler,
  type LogEntry,
  type WebhookRequest,
} from '../src/webhook/handler.js';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { FAKE_SECRET, eventBody, header } from './support/sign.js';

// Subscription schedule events are recorded as skipped on purpose: the kit does not store schedules (see the subscription concept page).
const SCHEDULE_TYPES = [
  'subscription_schedule.aborted',
  'subscription_schedule.canceled',
  'subscription_schedule.completed',
  'subscription_schedule.created',
  'subscription_schedule.expiring',
  'subscription_schedule.released',
  'subscription_schedule.updated',
] as const;

const NOW_MS = Date.parse('2026-11-19T12:00:00Z');
const NOW_S = Math.floor(NOW_MS / 1000);

// The real subscription handler set, with fake Stripe source and store objects: the handler set's keys are what the webhook handles.
const handlers = createSubscriptionHandlers({
  erased: false,
  source: { retrieve: () => Promise.resolve(null) },
  store: { revision: () => Promise.resolve('absent'), upsert: () => Promise.resolve(undefined) },
} as never);

describe('subscription schedule event types the kit records as skipped', () => {
  it('are not in the subscription handler set', () => {
    for (const type of SCHEDULE_TYPES) expect(Object.keys(handlers)).not.toContain(type);
  });

  it.each(SCHEDULE_TYPES)(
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
