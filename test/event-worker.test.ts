import { describe, expect, it } from 'vitest';
import {
  createFirestoreEventLedger,
  createEventWorker,
  createMemoryEventLedger,
  createMemoryEventQueue,
  createQueuedWebhookHandler,
  type EventLedger,
  type EventQueue,
  type LogEntry,
  type QueuedEvent,
  type WebhookRequest,
} from '../src/index.js';
import type { EventHandler } from '../src/webhook/handler.js';
import { createFakeFirestore } from './support/fake-firestore.js';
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
    handlers?: Record<string, EventHandler>;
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
  const worker = createEventWorker({
    ledger,
    handlers: options.handlers ?? {},
    log: (e) => logs.push(e),
  });
  return { ledger, queue, logs, handle, worker };
}

const gate = () => {
  let release: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { opened, release };
};

describe('the queued flow and its worker', () => {
  it('answers 200 at once while a slow handler is still running in the worker', async () => {
    const slow = gate();
    let finished = false;
    const t = setup({
      handlers: {
        'customer.subscription.updated': async () => {
          await slow.opened;
          finished = true;
        },
      },
    });
    expect((await t.handle(request())).status).toBe(200); // answered, the handler has not even started
    const job = t.queue.take() as QueuedEvent;
    const running = t.worker(job);
    await Promise.resolve();
    expect(finished).toBe(false);
    expect(await t.ledger.status('evt_test_0001')).toBe('queued');
    slow.release();
    expect(await running).toEqual({ status: 'done', outcome: 'applied' });
    expect(finished).toBe(true);
    expect(await t.ledger.status('evt_test_0001')).toBe('applied');
  });

  it('makes no second record for a repeat delivery, and enqueues it again only while its job is unfinished', async () => {
    const t = setup({ handlers: { 'customer.subscription.updated': () => Promise.resolve() } });
    await t.handle(request());
    const again = await t.handle(request());
    expect(again).toEqual({ status: 200, body: { received: true, duplicate: true, queued: true } });
    expect(t.queue.jobs).toHaveLength(2); // the first enqueue may have been lost: the job is queued again
    expect((t.ledger as ReturnType<typeof createMemoryEventLedger>).size()).toBe(1);
    await t.worker(t.queue.take() as QueuedEvent);
    const late = await t.handle(request());
    expect(late).toEqual({ status: 200, body: { received: true, duplicate: true } });
    expect(t.queue.jobs).toHaveLength(1); // nothing more enqueued once the event is finished
    expect(await t.worker(t.queue.take() as QueuedEvent)).toEqual({ status: 'duplicate' });
  });
});

describe('the worker', () => {
  it('moves the record to applied, or to skipped with the handler skip code, and skips a type without a handler', async () => {
    const t = setup({
      handlers: {
        'customer.subscription.updated': () => Promise.resolve({ skipped: 'no_user_id' }),
        'invoice.paid': () => Promise.resolve(),
      },
    });
    await t.handle(request(eventBody({ id: 'evt_test_1' })));
    await t.handle(request(eventBody({ id: 'evt_test_2', type: 'invoice.paid' })));
    await t.handle(request(eventBody({ id: 'evt_test_3', type: 'charge.refunded' })));
    const results = [];
    for (let job = t.queue.take(); job !== undefined; job = t.queue.take())
      results.push(await t.worker(job));
    expect(results).toEqual([
      { status: 'done', outcome: 'skipped', reason: 'no_user_id' },
      { status: 'done', outcome: 'applied' },
      { status: 'done', outcome: 'skipped' },
    ]);
    const ledger = t.ledger as ReturnType<typeof createMemoryEventLedger>;
    expect(ledger.get('evt_test_1')).toMatchObject({ outcome: 'skipped', skipCode: 'no_user_id' });
    expect(ledger.get('evt_test_2')?.outcome).toBe('applied');
  });

  it('throws and leaves the record queued when the handler fails, and the retry succeeds with no second record', async () => {
    let attempts = 0;
    const t = setup({
      handlers: {
        'customer.subscription.updated': () => {
          attempts += 1;
          return attempts === 1 ? Promise.reject(new Error('stripe down')) : Promise.resolve();
        },
      },
    });
    await t.handle(request());
    const job = t.queue.take() as QueuedEvent;
    await expect(t.worker(job)).rejects.toThrow('processing_failed');
    expect(await t.ledger.status('evt_test_0001')).toBe('queued');
    expect(await t.worker(job)).toEqual({ status: 'done', outcome: 'applied' }); // the queue delivers the job again
    expect(await t.ledger.status('evt_test_0001')).toBe('applied');
    expect((t.ledger as ReturnType<typeof createMemoryEventLedger>).size()).toBe(1);
    expect(attempts).toBe(2);
    expect(t.logs.map((l) => l.code)).toEqual(['queued', 'processing_failed', 'applied']);
    expect(JSON.stringify(t.logs)).not.toContain('stripe down');
  });

  it('throws when the ledger fails while completing, so the job runs again', async () => {
    const base = createMemoryEventLedger();
    let failComplete = true;
    const ledger: EventLedger = {
      ...base,
      complete: (...args) =>
        failComplete ? Promise.reject(new Error('db down')) : base.complete(...args),
    };
    const t = setup({
      ledger,
      handlers: { 'customer.subscription.updated': () => Promise.resolve() },
    });
    await t.handle(request());
    const job = t.queue.take() as QueuedEvent;
    await expect(t.worker(job)).rejects.toThrow('processing_failed');
    failComplete = false;
    expect(await t.worker(job)).toEqual({ status: 'done', outcome: 'applied' });
  });

  it('runs a finished event no more: a repeat job is a duplicate and the handler is not called', async () => {
    let ran = 0;
    const t = setup({
      handlers: {
        'customer.subscription.updated': () => {
          ran += 1;
          return Promise.resolve();
        },
      },
    });
    await t.handle(request());
    const job = t.queue.take() as QueuedEvent;
    await t.worker(job);
    expect(await t.worker(job)).toEqual({ status: 'duplicate' });
    expect(ran).toBe(1);
  });

  it('lets two runs of one job end with one record and one completion', async () => {
    const slow = gate();
    let ran = 0;
    const t = setup({
      handlers: {
        'customer.subscription.updated': async () => {
          ran += 1;
          await slow.opened;
        },
      },
    });
    await t.handle(request());
    const job = t.queue.take() as QueuedEvent;
    const first = t.worker(job);
    const second = t.worker(job);
    slow.release();
    expect(await Promise.all([first, second])).toEqual([
      { status: 'done', outcome: 'applied' },
      { status: 'done', outcome: 'applied' },
    ]);
    expect(ran).toBe(2); // handlers are repeat-safe, as in the inline flow
    expect((t.ledger as ReturnType<typeof createMemoryEventLedger>).size()).toBe(1);
    expect(await t.ledger.status('evt_test_0001')).toBe('applied');
  });

  it('drops a job that is not a usable test-mode event without running anything', async () => {
    let ran = 0;
    const t = setup({
      handlers: {
        'customer.subscription.updated': () => {
          ran += 1;
          return Promise.resolve();
        },
      },
    });
    const bad = [
      null,
      {},
      { event: null },
      { event: { id: 'x', type: 'customer.subscription.updated', livemode: false } },
      { event: { id: 'evt_1', type: 'customer.subscription.updated', livemode: true, data: {} } },
      'text',
    ];
    for (const job of bad) expect(await t.worker(job as never)).toEqual({ status: 'invalid_job' });
    const quiet = createEventWorker({ ledger: createMemoryEventLedger(), handlers: {} }); // no logger given: an invalid job is still answered
    expect(await quiet(null as never)).toEqual({ status: 'invalid_job' });
    expect(ran).toBe(0);
  });

  it('records a handler skip code that is not a plain code as invalid_reason', async () => {
    const t = setup({
      handlers: {
        'customer.subscription.updated': () => Promise.resolve({ skipped: 'Not A Code!' }),
      },
    });
    await t.handle(request());
    expect(await t.worker(t.queue.take() as QueuedEvent)).toEqual({
      status: 'done',
      outcome: 'skipped',
      reason: 'invalid_reason',
    });
  });
});

describe('the queued flow on a Firestore ledger', () => {
  it('records once as queued, completes once and never keeps the event body', async () => {
    const db = createFakeFirestore();
    const t = setup({
      ledger: createFirestoreEventLedger(db),
      handlers: { 'customer.subscription.updated': () => Promise.resolve() },
    });
    const body = eventBody({ data: { object: { id: 'sub_1', email: 'a@example.test' } } });
    await t.handle(request(body));
    expect(db.docs.get('stripeEvents/evt_test_0001')).toMatchObject({
      type: 'customer.subscription.updated',
      outcome: 'queued',
    });
    await t.handle(request(body));
    expect(db.docs.size).toBe(1);
    await t.worker(t.queue.take() as QueuedEvent);
    expect(db.docs.get('stripeEvents/evt_test_0001')).toMatchObject({ outcome: 'applied' });
    expect(Object.keys(db.docs.get('stripeEvents/evt_test_0001') ?? {}).sort()).toEqual([
      'expiresAt',
      'outcome',
      'receivedAt',
      'type',
    ]);
    expect(JSON.stringify([...db.docs.values()])).not.toContain('example.test');
  });

  it('refuses an unusable ledger when it is created', () => {
    expect(() => createEventWorker({ ledger: {} as never })).toThrow(TypeError);
  });
});
