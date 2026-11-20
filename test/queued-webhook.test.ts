import { describe, expect, it } from 'vitest';
import {
  createMemoryEventLedger,
  createMemoryEventQueue,
  createQueuedWebhookHandler,
  type EventLedger,
  type EventQueue,
  type LogEntry,
  type WebhookRequest,
} from '../src/index.js';
import { FAKE_SECRET, eventBody, header } from './support/sign.js';

const NOW_MS = Date.parse('2026-11-20T12:00:00Z');
const NOW_S = Math.floor(NOW_MS / 1000);

function request(
  body = eventBody(),
  overrides: Partial<WebhookRequest> = {},
  signedAt = NOW_S,
): WebhookRequest {
  return {
    method: 'POST',
    headers: { 'stripe-signature': header(FAKE_SECRET, signedAt, body) },
    rawBody: body,
    ...overrides,
  };
}

function setup(
  options: {
    ledger?: EventLedger;
    queue?: EventQueue;
  } = {},
) {
  const ledger = options.ledger ?? createMemoryEventLedger();
  const queue = createMemoryEventQueue();
  const logs: LogEntry[] = [];
  const handle = createQueuedWebhookHandler({
    endpointSecret: FAKE_SECRET,
    ledger,
    queue: options.queue ?? queue,
    now: () => NOW_MS,
    log: (e) => logs.push(e),
  });
  return { ledger, queue, logs, handle };
}

describe('the queued endpoint', () => {
  it('records the event once as queued, puts one job on the queue and answers 200 with nothing else done', async () => {
    const t = setup();
    const response = await t.handle(request());
    expect(response).toEqual({ status: 200, body: { received: true, queued: true } });
    expect(t.queue.jobs).toHaveLength(1);
    expect(t.queue.jobs[0]).toMatchObject({
      event: { id: 'evt_test_0001', type: 'customer.subscription.updated', livemode: false },
      receivedMs: NOW_MS,
    });
    expect(await t.ledger.status('evt_test_0001')).toBe('queued');
    expect(t.logs).toEqual([
      { code: 'queued', eventId: 'evt_test_0001', type: 'customer.subscription.updated' },
    ]);
  });

  it('answers 500 and leaves the record queued when the queue fails, and the repeat enqueues the job', async () => {
    const ledger = createMemoryEventLedger();
    let down = true;
    const queue: EventQueue = {
      enqueue: () => (down ? Promise.reject(new Error('queue down')) : Promise.resolve()),
    };
    const t = setup({ ledger, queue });
    expect(await t.handle(request())).toEqual({ status: 500, body: { error: 'enqueue_failed' } });
    expect(await ledger.status('evt_test_0001')).toBe('queued');
    down = false;
    expect((await t.handle(request())).status).toBe(200);
    expect(t.logs.map((l) => l.code)).toEqual(['enqueue_failed', 'duplicate']);
  });

  it('answers 500 and enqueues nothing when the ledger fails', async () => {
    const base = createMemoryEventLedger();
    const ledger: EventLedger = { ...base, reserve: () => Promise.reject(new Error('db down')) };
    const t = setup({ ledger });
    expect(await t.handle(request())).toEqual({
      status: 500,
      body: { error: 'processing_failed' },
    });
    expect(t.queue.jobs).toEqual([]);
  });

  it('answers a refusal the same way when no logger is given', async () => {
    const handle = createQueuedWebhookHandler({
      endpointSecret: FAKE_SECRET,
      ledger: createMemoryEventLedger(),
      queue: createMemoryEventQueue(),
      now: () => NOW_MS,
    });
    expect((await handle(request(eventBody(), { method: 'GET' }))).status).toBe(405);
    expect((await handle(request())).status).toBe(200);
  });

  it('refuses what the inline endpoint refuses, writing and enqueueing nothing', async () => {
    const t = setup();
    const cases: [WebhookRequest, number, string][] = [
      [request(eventBody(), { method: 'GET' }), 405, 'method_not_allowed'],
      [request(eventBody(), { headers: {} }), 400, 'missing_header'],
      [request(eventBody(), { headers: { 'stripe-signature': 't=1,v1=abc' } }), 400, 'no_match'],
      [request(eventBody(), {}, NOW_S - 4_000), 400, 'stale'],
      [request('not json'), 400, 'invalid_body'],
      [request(eventBody({ livemode: true })), 400, 'live_event_refused'],
      [request(eventBody({ id: 'bad id' })), 400, 'invalid_event'],
    ];
    for (const [req, status, code] of cases) {
      expect(await t.handle(req), code).toEqual({ status, body: { error: code } });
    }
    expect((t.ledger as ReturnType<typeof createMemoryEventLedger>).size()).toBe(0);
    expect(t.queue.jobs).toEqual([]);
  });

  it('logs an event in another API version, still queues it, and keeps no event body in the record', async () => {
    const t = setup();
    await t.handle(
      request(
        eventBody({
          api_version: '2019-02-19',
          data: { object: { id: 'sub_1', email: 'a@example.test' } },
        }),
      ),
    );
    expect(t.logs[0]).toMatchObject({ code: 'api_version_mismatch', apiVersion: '2019-02-19' });
    const record = (t.ledger as ReturnType<typeof createMemoryEventLedger>).get('evt_test_0001');
    expect(Object.keys(record ?? {}).sort()).toEqual([
      'expiresAt',
      'id',
      'outcome',
      'receivedAt',
      'type',
    ]);
    expect(JSON.stringify(record)).not.toContain('example.test');
  });

  it('refuses an unusable ledger or queue when it is created', () => {
    const ledger = createMemoryEventLedger();
    const queue = createMemoryEventQueue();
    expect(() =>
      createQueuedWebhookHandler({ endpointSecret: FAKE_SECRET, ledger: {} as never, queue }),
    ).toThrow(TypeError);
    expect(() =>
      createQueuedWebhookHandler({ endpointSecret: FAKE_SECRET, ledger, queue: {} as never }),
    ).toThrow(TypeError);
    expect(() => createQueuedWebhookHandler({ endpointSecret: 'nope', ledger, queue })).toThrow(
      TypeError,
    );
  });
});
