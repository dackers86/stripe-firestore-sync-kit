import { describe, expect, it } from 'vitest';
import {
  createEventProcessor,
  parseEventFields,
  type EventHandler,
  type LogEntry,
  type WebhookEvent,
} from '../src/webhook/handler.js';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { FAKE_SECRET } from './support/sign.js';

const NOW = Date.parse('2026-11-19T12:00:00Z');
const event = (over: Partial<WebhookEvent> = {}): WebhookEvent => ({
  id: 'evt_test_1',
  type: 'customer.subscription.updated',
  livemode: false,
  data: { object: { id: 'sub_1' } },
  ...over,
});

function setup(handler: EventHandler = () => Promise.resolve()) {
  const store = createMemoryEventStore();
  const logs: LogEntry[] = [];
  const process = createEventProcessor({
    endpointSecret: FAKE_SECRET,
    store,
    now: () => NOW,
    log: (l) => logs.push(l),
    handlers: { 'customer.subscription.updated': handler },
  });
  return { store, logs, process };
}

describe('createEventProcessor', () => {
  it('runs the handler and records the event once, with the time it is given', async () => {
    let runs = 0;
    const { process, store } = setup(() => {
      runs += 1;
      return Promise.resolve();
    });
    expect(await process(event(), NOW + 5000)).toEqual({ status: 'recorded', outcome: 'applied' });
    expect(store.get('evt_test_1')?.receivedAt).toBe(new Date(NOW + 5000).toISOString());
    expect(await process(event())).toEqual({ status: 'duplicate' });
    expect(runs).toBe(1);
  });

  it('records a handler skip with its reason, and an event without a handler as skipped', async () => {
    const skipping = setup(() => Promise.resolve({ skipped: 'no_uid' }));
    expect(await skipping.process(event())).toEqual({
      status: 'recorded',
      outcome: 'skipped',
      reason: 'no_uid',
    });
    expect(skipping.store.get('evt_test_1')?.skipCode).toBe('no_uid');
    const none = setup();
    expect(await none.process(event({ id: 'evt_test_2', type: 'some.other.type' }))).toEqual({
      status: 'recorded',
      outcome: 'skipped',
    });
  });

  it('rejects and records nothing when the work fails, so a later run does the work again', async () => {
    let fail = true;
    const { process, store, logs } = setup(() =>
      fail ? Promise.reject(new Error('boom')) : Promise.resolve(),
    );
    await expect(process(event())).rejects.toThrow('processing_failed');
    expect(store.size()).toBe(0);
    expect(logs.map((l) => l.code)).toEqual(['processing_failed']);
    fail = false;
    expect((await process(event())).status).toBe('recorded');
  });
});

describe('parseEventFields', () => {
  it('accepts a test-mode event object and refuses a live one, a bad id, a bad type and a missing mode', () => {
    expect(parseEventFields({ id: 'evt_test_1', type: 'a.b', livemode: false, data: 1 })).toEqual({
      kind: 'event',
      event: { id: 'evt_test_1', type: 'a.b', livemode: false, data: 1 },
    });
    expect(parseEventFields({ id: 'evt_test_1', type: 'a.b', livemode: true })).toEqual({
      kind: 'live_event_refused',
      eventId: 'evt_test_1',
      type: 'a.b',
    });
    for (const bad of [
      { id: 'x', type: 'a.b', livemode: false },
      { id: 'evt_1', type: 'A B', livemode: false },
      { id: 'evt_1', type: 'a.b' },
      {},
    ]) {
      expect(parseEventFields(bad).kind).toBe('invalid_event');
    }
  });
});
