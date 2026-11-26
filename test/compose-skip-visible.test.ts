import { describe, expect, it } from 'vitest';
import { composeHandlers } from '../src/webhook/compose.js';
import { createWebhookHandler, type EventHandler, type LogEntry } from '../src/webhook/handler.js';
import { createMemoryEventLedger } from '../src/webhook/memory-ledger.js';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { createEventWorker } from '../src/webhook/worker.js';
import { FAKE_SECRET, eventBody, header } from './support/sign.js';

const NOW_MS = Date.parse('2026-11-26T12:00:00Z');
const TYPE = 'invoice.paid';
const applies: EventHandler = () => Promise.resolve();
const skips =
  (code: string): EventHandler =>
  () =>
    Promise.resolve({ skipped: code });
const compose = (...handlers: EventHandler[]) =>
  composeHandlers(...handlers.map((handler) => ({ [TYPE]: handler })));

async function inline(handlers: Record<string, EventHandler>) {
  const store = createMemoryEventStore();
  const logs: LogEntry[] = [];
  const handle = createWebhookHandler({
    endpointSecret: FAKE_SECRET,
    store,
    handlers,
    now: () => NOW_MS,
    log: (entry) => logs.push(entry),
  });
  const rawBody = eventBody({ id: 'evt_test_0001', type: TYPE, data: { object: { id: 'in_1' } } });
  const send = () =>
    handle({
      method: 'POST',
      headers: { 'stripe-signature': header(FAKE_SECRET, NOW_MS / 1000, rawBody) },
      rawBody,
    });
  const response = await send();
  return { store, logs, response, send };
}

const skipLines = (logs: readonly LogEntry[]) =>
  logs.filter((entry) => entry.code === 'handler_skipped');

describe('a skip inside composed handlers is visible in the log', () => {
  for (const [name, order] of [
    ['before', [skips('no_user_id'), applies]],
    ['after', [applies, skips('no_user_id')]],
  ] as const) {
    it(`logs the code of a handler that skips ${name} one that applies, and the event stays applied`, async () => {
      const t = await inline(compose(...order));
      expect(t.response.body).toEqual({ received: true, outcome: 'applied' });
      expect(skipLines(t.logs)).toEqual([
        { code: 'handler_skipped', reason: 'no_user_id', eventId: 'evt_test_0001', type: TYPE },
      ]);
      expect(t.logs.at(-1)).toEqual({ code: 'applied', eventId: 'evt_test_0001', type: TYPE });
      const record = t.store.get('evt_test_0001');
      expect(record?.outcome).toBe('applied');
      expect(record).not.toHaveProperty('skipCode');
    });
  }

  it('logs every further code when all skip, and records the first as before', async () => {
    const t = await inline(compose(skips('not_a_payment'), skips('no_uid'), skips('no_user_id')));
    expect(t.store.get('evt_test_0001')).toMatchObject({
      outcome: 'skipped',
      skipCode: 'not_a_payment',
    });
    expect(skipLines(t.logs).map((entry) => entry.reason)).toEqual(['no_uid', 'no_user_id']);
    expect(t.logs.at(-1)).toMatchObject({ code: 'skipped', reason: 'not_a_payment' });
  });

  it('keeps the codes of a composition inside a composition', async () => {
    const t = await inline(
      compose(compose(applies, skips('no_uid'))[TYPE] as EventHandler, applies),
    );
    expect(skipLines(t.logs).map((entry) => entry.reason)).toEqual(['no_uid']);
  });

  it('logs a code that is not a plain word as invalid_reason, never the text', async () => {
    const t = await inline(compose(applies, skips('user_1 has no record!')));
    expect(skipLines(t.logs).map((entry) => entry.reason)).toEqual(['invalid_reason']);
    expect(JSON.stringify(t.logs)).not.toContain('user_1');
  });

  it('logs nothing extra when no handler skips, or again for a repeat delivery', async () => {
    const clean = await inline(compose(applies, applies));
    expect(skipLines(clean.logs)).toEqual([]);
    const t = await inline(compose(applies, skips('no_uid')));
    await t.send();
    expect(skipLines(t.logs)).toHaveLength(1);
  });

  it('logs nothing when a handler fails: nothing is recorded and the retry runs all again', async () => {
    const t = await inline(compose(skips('no_uid'), () => Promise.reject(new Error('down'))));
    expect(t.response.status).toBe(500);
    expect(skipLines(t.logs)).toEqual([]);
  });

  it('is logged by the queue worker too, with the record applied', async () => {
    const ledger = createMemoryEventLedger();
    const logs: LogEntry[] = [];
    const worker = createEventWorker({
      ledger,
      handlers: compose(applies, skips('no_uid')),
      log: (entry) => logs.push(entry),
    });
    const event = { id: 'evt_test_0001', type: TYPE, livemode: false, data: { object: {} } };
    await ledger.reserve({
      id: event.id,
      type: TYPE,
      receivedAt: new Date(NOW_MS).toISOString(),
      expiresAt: new Date(NOW_MS + 1000).toISOString(),
      outcome: 'queued',
    } as never);
    expect(await worker({ event } as never)).toEqual({ status: 'done', outcome: 'applied' });
    expect(skipLines(logs)).toEqual([
      { code: 'handler_skipped', reason: 'no_uid', eventId: 'evt_test_0001', type: TYPE },
    ]);
  });
});
