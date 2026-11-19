import { describe, expect, it } from 'vitest';
import { composeHandlers } from '../src/webhook/compose.js';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { createWebhookHandler, type EventHandler, type LogEntry } from '../src/webhook/handler.js';
import { FAKE_SECRET, eventBody, header } from './support/sign.js';

const NOW_MS = Date.parse('2026-11-19T12:00:00Z');
const NOW_S = Math.floor(NOW_MS / 1000);
const TYPE = 'checkout.session.completed';

function run(handlers: Record<string, EventHandler>, id = 'evt_test_0001') {
  const store = createMemoryEventStore();
  const logs: LogEntry[] = [];
  const handle = createWebhookHandler({
    endpointSecret: FAKE_SECRET,
    store,
    handlers,
    now: () => NOW_MS,
    log: (e) => logs.push(e),
  });
  const send = (eventId = id) => {
    const body = eventBody({ id: eventId, type: TYPE, data: { object: { id: 'cs_test_1' } } });
    return handle({
      method: 'POST',
      headers: { 'stripe-signature': header(FAKE_SECRET, NOW_S, body) },
      rawBody: body,
    });
  };
  return { store, logs, send };
}

describe('composeHandlers', () => {
  it('keeps handlers for different event types as they are', () => {
    const a: EventHandler = () => Promise.resolve();
    const b: EventHandler = () => Promise.resolve();
    const merged = composeHandlers({ 'a.one': a }, { 'b.two': b });
    expect(Object.keys(merged).sort()).toEqual(['a.one', 'b.two']);
    expect(merged['a.one']).toBe(a);
  });

  it('runs every handler of a shared type in order, and the event is recorded once', async () => {
    const order: string[] = [];
    const { send, store } = run(
      composeHandlers(
        {
          [TYPE]: () => {
            order.push('payments');
            return Promise.resolve();
          },
        },
        {
          [TYPE]: () => {
            order.push('subscriptions');
            return Promise.resolve();
          },
        },
      ),
    );
    expect(await send()).toEqual({ status: 200, body: { received: true, outcome: 'applied' } });
    expect(order).toEqual(['payments', 'subscriptions']);
    expect(store.size()).toBe(1);
    expect((await send()).body).toEqual({ received: true, duplicate: true });
    expect(order).toHaveLength(2);
  });

  it('lets a handler that skips not block the others, and the event counts as applied', async () => {
    const order: string[] = [];
    const { send, store } = run(
      composeHandlers(
        {
          [TYPE]: () => {
            order.push('first');
            return Promise.resolve({ skipped: 'not_a_payment' });
          },
        },
        {
          [TYPE]: () => {
            order.push('second');
            return Promise.resolve();
          },
        },
      ),
    );
    await send();
    expect(order).toEqual(['first', 'second']);
    expect(store.get('evt_test_0001')?.outcome).toBe('applied');
  });

  it('records the event as skipped, with the first code, when every handler skipped', async () => {
    const { send, store, logs } = run(
      composeHandlers(
        { [TYPE]: () => Promise.resolve({ skipped: 'not_a_payment' }) },
        { [TYPE]: () => Promise.resolve({ skipped: 'not_a_subscription' }) },
      ),
    );
    await send();
    expect(store.get('evt_test_0001')?.outcome).toBe('skipped');
    expect(logs.at(-1)).toMatchObject({ code: 'skipped', reason: 'not_a_payment' });
  });

  it('answers 500 and records nothing when any handler fails, after running the others, so the retry runs all again', async () => {
    let healthy = false;
    const order: string[] = [];
    const { send, store } = run(
      composeHandlers(
        {
          [TYPE]: () => {
            order.push('first');
            return healthy ? Promise.resolve() : Promise.reject(new Error('down'));
          },
        },
        {
          [TYPE]: () => {
            order.push('second');
            return Promise.resolve();
          },
        },
      ),
    );
    expect((await send()).status).toBe(500);
    expect(store.size()).toBe(0);
    expect(order).toEqual(['first', 'second']);
    healthy = true;
    expect((await send()).status).toBe(200);
    expect(order).toEqual(['first', 'second', 'first', 'second']);
    expect(store.size()).toBe(1);
  });

  it('fails with the first error when several handlers fail', async () => {
    const handlers = composeHandlers(
      { [TYPE]: () => Promise.reject(new Error('one')) },
      { [TYPE]: () => Promise.reject(new Error('two')) },
    );
    await expect(
      handlers[TYPE]?.({ id: 'evt_test_1', type: TYPE, livemode: false, data: {} }),
    ).rejects.toThrow('one');
  });

  it('does not change the registries it was given', () => {
    const a = { [TYPE]: () => Promise.resolve() };
    const b = { [TYPE]: () => Promise.resolve() };
    composeHandlers(a, b);
    expect(Object.keys(a)).toEqual([TYPE]);
    expect(Object.keys(b)).toEqual([TYPE]);
  });
});
