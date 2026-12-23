import { describe, expect, it } from 'vitest';
import {
  createEventWorker,
  createMemoryEventLedger,
  createMemoryEventQueue,
  createQueuedEventReplay,
  createQueuedWebhookHandler,
  type LogEntry,
  type WebhookRequest,
} from '../src/index.js';
import type { EventHandler } from '../src/webhook/handler.js';
import { FAKE_SECRET, eventBody, header } from './support/sign.js';

const START_MS = Date.parse('2026-11-20T12:00:00Z');
const HOUR_MS = 3_600_000;
const EVENT = JSON.parse(eventBody()) as Record<string, unknown>;

function delivery(body = eventBody()): WebhookRequest {
  return {
    method: 'POST',
    headers: { 'stripe-signature': header(FAKE_SECRET, Math.floor(START_MS / 1000), body) },
    rawBody: body,
  };
}

/** A Stripe events source that answers the stored events by id, and fails like Stripe for any other. */
function eventsSource(events: Record<string, unknown>[], mode: 'test' | 'live' = 'test') {
  const asked: string[] = [];
  return {
    asked,
    mode,
    retrieve(id: string) {
      asked.push(id);
      const found = events.find((e) => e['id'] === id);
      if (found !== undefined) return Promise.resolve(found);
      return Promise.reject(
        Object.assign(new Error('No such event'), { statusCode: 404, code: 'resource_missing' }),
      );
    },
  };
}

const record = (id: string, receivedMs: number) => ({
  id,
  type: 'customer.subscription.updated',
  receivedAt: new Date(receivedMs).toISOString(),
  expiresAt: new Date(receivedMs + 30 * 24 * HOUR_MS).toISOString(),
});

describe('replaying events whose record stays queued', () => {
  it('puts a job that used up the retries of the queue back on it, and the worker then finishes its record', async () => {
    const ledger = createMemoryEventLedger();
    const queue = createMemoryEventQueue();
    const endpoint = createQueuedWebhookHandler({
      endpointSecret: FAKE_SECRET,
      ledger,
      queue,
      now: () => START_MS,
    });
    expect((await endpoint(delivery())).status).toBe(200);

    // The handler fails on every attempt the queue makes; after its last retry the queue drops the job.
    let healthy = false;
    const handler: EventHandler = () => {
      if (!healthy) return Promise.reject(new Error('down'));
      return Promise.resolve();
    };
    const worker = createEventWorker({
      ledger,
      handlers: { 'customer.subscription.updated': handler },
    });
    const job = queue.take();
    if (job === undefined) throw new Error('no job');
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await expect(worker(job)).rejects.toThrow('processing_failed');
    }
    expect(queue.jobs).toHaveLength(0);
    expect(ledger.get('evt_test_0001')?.outcome).toBe('queued');

    healthy = true;
    const logs: LogEntry[] = [];
    const events = eventsSource([EVENT]);
    const replay = createQueuedEventReplay({
      ledger,
      queue,
      events,
      now: () => START_MS + 2 * HOUR_MS,
      log: (entry) => logs.push(entry),
    });
    expect(await replay()).toEqual({
      found: 1,
      enqueued: 1,
      finished: 0,
      unavailable: 0,
      refused: 0,
      failed: 0,
      givenUp: 0,
      held: 0,
    });
    expect(events.asked).toEqual(['evt_test_0001']);
    expect(queue.jobs).toEqual([
      {
        event: {
          id: 'evt_test_0001',
          type: 'customer.subscription.updated',
          livemode: false,
          data: EVENT['data'],
        },
        receivedMs: START_MS,
      },
    ]);
    expect(logs).toEqual([
      { code: 'replay_enqueued', eventId: 'evt_test_0001', type: 'customer.subscription.updated' },
    ]);

    const replayed = queue.take();
    if (replayed === undefined) throw new Error('no replayed job');
    expect(await worker(replayed)).toEqual({ status: 'done', outcome: 'applied' });
    expect(ledger.get('evt_test_0001')?.outcome).toBe('applied');
    expect(await replay()).toMatchObject({ found: 0, enqueued: 0 });
  });

  it('leaves a record younger than the minimum age alone, and takes at most the set number per run', async () => {
    const ledger = createMemoryEventLedger();
    await ledger.reserve(record('evt_old_1', START_MS));
    await ledger.reserve(record('evt_old_2', START_MS + 1000));
    await ledger.reserve(record('evt_young', START_MS + 50 * 60_000));
    const queue = createMemoryEventQueue();
    const events = eventsSource(
      ['evt_old_1', 'evt_old_2', 'evt_young'].map((id) => ({ ...EVENT, id })),
    );
    const replay = createQueuedEventReplay({
      ledger,
      queue,
      events,
      minAgeMinutes: 30,
      maxEvents: 1,
      now: () => START_MS + HOUR_MS,
    });
    expect(await replay()).toMatchObject({ found: 1, enqueued: 1 });
    expect(events.asked).toEqual(['evt_old_1']);
    const all = createQueuedEventReplay({
      ledger,
      queue,
      events,
      minAgeMinutes: 30,
      now: () => START_MS + HOUR_MS,
    });
    // evt_old_1 was replayed a moment ago, so only evt_old_2 is due.
    expect(await all()).toMatchObject({ found: 1, enqueued: 1 });
    expect(events.asked).toEqual(['evt_old_1', 'evt_old_2']);
  });

  it('enqueues nothing for a record finished meanwhile, an event Stripe no longer has, an event of the other mode or another id, or a failed call', async () => {
    const ledger = createMemoryEventLedger();
    for (const id of ['evt_done', 'evt_gone', 'evt_live', 'evt_other', 'evt_fail'])
      await ledger.reserve(record(id, START_MS));
    const queue = createMemoryEventQueue();
    const finder = {
      ...ledger,
      async findQueued(before: string, limit: number) {
        const found = await ledger.findQueued(before, limit);
        await ledger.complete('evt_done', 'applied'); // another worker finishes it after it was listed
        return found;
      },
    };
    const events = {
      mode: 'test' as const,
      retrieve(id: string) {
        if (id === 'evt_live') return Promise.resolve({ ...EVENT, id, livemode: true });
        if (id === 'evt_other') return Promise.resolve({ ...EVENT, id: 'evt_else' });
        if (id === 'evt_fail') return Promise.reject(new Error('timeout'));
        if (id === 'evt_done') return Promise.resolve({ ...EVENT, id });
        return Promise.reject(
          Object.assign(new Error('No such event'), { statusCode: 404, code: 'resource_missing' }),
        );
      },
    };
    const logs: LogEntry[] = [];
    const replay = createQueuedEventReplay({
      ledger: finder,
      queue,
      events,
      now: () => START_MS + 2 * HOUR_MS,
      log: (entry) => logs.push(entry),
    });
    expect(await replay()).toEqual({
      found: 5,
      enqueued: 0,
      finished: 1,
      unavailable: 1,
      refused: 2,
      failed: 1,
      givenUp: 0,
      held: 0,
    });
    expect(queue.jobs).toEqual([]);
    expect(logs.map((l) => [l.code, l.eventId])).toEqual([
      ['duplicate', 'evt_done'],
      ['replay_failed', 'evt_fail'],
      ['replay_unavailable', 'evt_gone'],
      ['replay_refused', 'evt_live'],
      ['replay_refused', 'evt_other'],
    ]);
    for (const id of ['evt_gone', 'evt_live', 'evt_other', 'evt_fail'])
      expect(ledger.get(id)?.outcome, id).toBe('queued');
  });

  it('counts a job the queue refuses as failed and leaves its record queued for the next run', async () => {
    const ledger = createMemoryEventLedger();
    await ledger.reserve(record('evt_test_0001', START_MS));
    const replay = createQueuedEventReplay({
      ledger,
      queue: { enqueue: () => Promise.reject(new Error('quota')) },
      events: eventsSource([EVENT]),
      now: () => START_MS + 2 * HOUR_MS,
    });
    expect(await replay()).toMatchObject({ found: 1, enqueued: 0, failed: 1 });
    expect(ledger.get('evt_test_0001')?.outcome).toBe('queued');
  });

  it('refuses a ledger that cannot list queued records, a missing queue or events source, and settings out of range', () => {
    const base = {
      ledger: createMemoryEventLedger(),
      queue: createMemoryEventQueue(),
      events: eventsSource([]),
    };
    const plain = { ...base.ledger, findQueued: undefined };
    expect(() => createQueuedEventReplay({ ...base, ledger: plain as never })).toThrow(TypeError);
    expect(() => createQueuedEventReplay({ ...base, queue: {} as never })).toThrow(TypeError);
    expect(() => createQueuedEventReplay({ ...base, events: {} as never })).toThrow(TypeError);
    for (const minAgeMinutes of [0, 1.5, 43_201])
      expect(
        () => createQueuedEventReplay({ ...base, minAgeMinutes }),
        String(minAgeMinutes),
      ).toThrow(RangeError);
    for (const maxEvents of [0, 2.5, 1001])
      expect(() => createQueuedEventReplay({ ...base, maxEvents }), String(maxEvents)).toThrow(
        RangeError,
      );
  });

  it('counts only a replay that cannot succeed by waiting against the record, with a fixed code only', async () => {
    const ledger = createMemoryEventLedger();
    for (const id of ['evt_fail', 'evt_gone', 'evt_other'])
      await ledger.reserve(record(id, START_MS));
    const events = {
      mode: 'test' as const,
      retrieve(id: string) {
        if (id === 'evt_other') return Promise.resolve({ ...EVENT, id: 'evt_else' });
        if (id === 'evt_fail')
          return Promise.reject(
            Object.assign(new TypeError('timeout for cus_123 evt_fail'), { code: 'ETIMEDOUT' }),
          );
        return Promise.reject(
          Object.assign(new Error('No such event'), { statusCode: 404, code: 'resource_missing' }),
        );
      },
    };
    const replay = createQueuedEventReplay({
      ledger,
      queue: createMemoryEventQueue(),
      events,
      now: () => START_MS + 2 * HOUR_MS,
    });
    await replay();
    expect(ledger.get('evt_fail')).not.toHaveProperty('replayFailures');
    expect(ledger.get('evt_gone')).toMatchObject({
      replayFailures: 1,
      replayLastError: 'replay_unavailable',
    });
    expect(ledger.get('evt_other')).toMatchObject({
      replayFailures: 1,
      replayLastError: 'replay_refused',
    });
    expect(
      JSON.stringify([...['evt_fail', 'evt_gone', 'evt_other'].map((id) => ledger.get(id))]),
    ).not.toMatch(/cus_123|timeout|No such/);
  });

  it('never counts a fetch or enqueue that failed, or an event of the other mode, however many runs it takes', async () => {
    const ledger = createMemoryEventLedger();
    for (const id of ['evt_down', 'evt_queue', 'evt_live'])
      await ledger.reserve(record(id, START_MS));
    const replay = createQueuedEventReplay({
      ledger,
      queue: { enqueue: () => Promise.reject(new Error('quota')) },
      events: {
        mode: 'test' as const,
        retrieve(id: string) {
          if (id === 'evt_down') return Promise.reject(new Error('stripe is down'));
          if (id === 'evt_live') return Promise.resolve({ ...EVENT, id, livemode: true });
          return Promise.resolve({ ...EVENT, id });
        },
      },
      now: () => START_MS + 2 * HOUR_MS,
    });
    for (let run = 1; run <= 8; run += 1)
      expect(await replay(), `run ${String(run)}`).toMatchObject({ found: 3, givenUp: 0 });
    for (const id of ['evt_down', 'evt_queue', 'evt_live'])
      expect(ledger.get(id), id).not.toHaveProperty('replayFailures');
  });

  it('tries a record that keeps failing four times more, gives it up on the fifth failure, logs it once and leaves it queued', async () => {
    const ledger = createMemoryEventLedger();
    await ledger.reserve(record('evt_stuck', START_MS));
    const events = eventsSource([]);
    const logs: LogEntry[] = [];
    const replay = createQueuedEventReplay({
      ledger,
      queue: createMemoryEventQueue(),
      events,
      now: () => START_MS + 2 * HOUR_MS,
      log: (entry) => logs.push(entry),
    });
    for (let run = 1; run <= 4; run += 1)
      expect(await replay(), `run ${String(run)}`).toMatchObject({
        found: 1,
        unavailable: 1,
        givenUp: 0,
      });
    expect(logs.some((l) => l.code === 'replay_given_up')).toBe(false);
    expect(await replay()).toMatchObject({ found: 1, unavailable: 1, givenUp: 1 });
    expect(logs.filter((l) => l.code === 'replay_given_up')).toEqual([
      { code: 'replay_given_up', eventId: 'evt_stuck', type: 'customer.subscription.updated' },
    ]);
    expect(await replay()).toMatchObject({ found: 0, givenUp: 0 });
    expect(events.asked).toHaveLength(5);
    expect(ledger.get('evt_stuck')).toMatchObject({ outcome: 'queued', replayFailures: 5 });
  });

  it('stops replaying a record whose handler always fails after five replays, logs it once, and then replays the newer record', async () => {
    const ledger = createMemoryEventLedger();
    await ledger.reserve(record('evt_always_fails', START_MS));
    await ledger.reserve(record('evt_newer', START_MS + 1000));
    const queue = createMemoryEventQueue();
    const logs: LogEntry[] = [];
    const worker = createEventWorker({
      ledger,
      handlers: {
        'customer.subscription.updated': (event) =>
          event.id === 'evt_always_fails' ? Promise.reject(new Error('down')) : Promise.resolve(),
      },
    });
    // Each run is a day after the one before, so a record is always due again.
    let nowMs = START_MS + 2 * HOUR_MS;
    const replay = createQueuedEventReplay({
      ledger,
      queue,
      events: eventsSource([
        { ...EVENT, id: 'evt_always_fails' },
        { ...EVENT, id: 'evt_newer' },
      ]),
      maxEvents: 1,
      now: () => nowMs,
      log: (entry) => logs.push(entry),
    });
    const drain = async (): Promise<void> => {
      for (let job = queue.take(); job !== undefined; job = queue.take()) {
        await worker(job).catch(() => undefined);
      }
    };
    for (let run = 1; run <= 5; run += 1) {
      expect(await replay(), `run ${String(run)}`).toMatchObject({
        found: 1,
        enqueued: 1,
        givenUp: 0,
      });
      expect(logs.filter((l) => l.eventId === 'evt_newer')).toEqual([]);
      await drain();
      nowMs += 24 * HOUR_MS;
    }
    expect(await replay()).toMatchObject({ found: 1, enqueued: 0, givenUp: 1 });
    expect(logs.filter((l) => l.code === 'replay_given_up')).toEqual([
      {
        code: 'replay_given_up',
        eventId: 'evt_always_fails',
        type: 'customer.subscription.updated',
      },
    ]);
    expect(await replay()).toMatchObject({ found: 1, enqueued: 1, givenUp: 0 });
    await drain();
    expect(ledger.get('evt_newer')?.outcome).toBe('applied');
    expect(await replay()).toMatchObject({ found: 0, givenUp: 0 });
    expect(logs.filter((l) => l.code === 'replay_given_up')).toHaveLength(1);
    expect(ledger.get('evt_always_fails')).toMatchObject({ outcome: 'queued', replayAttempts: 6 });
  });

  it('gives a record up only after a replay of it was queued five times, not for one that was finished by then', async () => {
    const ledger = createMemoryEventLedger();
    await ledger.reserve(record('evt_test_0001', START_MS));
    const queue = createMemoryEventQueue();
    const worker = createEventWorker({
      ledger,
      handlers: { 'customer.subscription.updated': () => Promise.resolve() },
    });
    const replay = createQueuedEventReplay({
      ledger,
      queue,
      events: eventsSource([EVENT]),
      now: () => START_MS + 2 * HOUR_MS,
    });
    expect(await replay()).toMatchObject({ enqueued: 1, givenUp: 0 });
    const job = queue.take();
    if (job === undefined) throw new Error('no job');
    await worker(job);
    expect(await replay()).toMatchObject({ found: 0, enqueued: 0, givenUp: 0 });
    expect(ledger.get('evt_test_0001')).toMatchObject({ outcome: 'applied', replayAttempts: 1 });
  });

  it('still replays a newer record when more than a thousand older records cannot be replayed', async () => {
    const ledger = createMemoryEventLedger();
    const stuck = 1001;
    for (let i = 0; i < stuck; i += 1)
      await ledger.reserve(record(`evt_stuck_${String(i).padStart(4, '0')}`, START_MS + i));
    await ledger.reserve(record('evt_test_0001', START_MS + 5000));
    const queue = createMemoryEventQueue();
    const replay = createQueuedEventReplay({
      ledger,
      queue,
      events: eventsSource([EVENT]),
      maxEvents: 1000,
      now: () => START_MS + 2 * HOUR_MS,
    });
    let runs = 0;
    while (queue.jobs.length === 0 && runs < 20) {
      runs += 1;
      await replay();
    }
    expect(queue.jobs.map((job) => job.event.id)).toEqual(['evt_test_0001']);
    expect(runs).toBeLessThanOrEqual(6);
    expect(ledger.get('evt_stuck_1000')).toMatchObject({ outcome: 'queued' });
    expect(ledger.get('evt_stuck_0000')).toMatchObject({ outcome: 'queued', replayFailures: 5 });
  });

  it('leaves a ledger that cannot record failures working as before', async () => {
    const memory = createMemoryEventLedger();
    await memory.reserve(record('evt_test_0001', START_MS));
    const custom = {
      reserve: (r: Parameters<typeof memory.reserve>[0]) => memory.reserve(r),
      status: (id: string) => memory.status(id),
      complete: (id: string, outcome: 'applied' | 'skipped') => memory.complete(id, outcome),
      findQueued: (before: string, limit: number) => memory.findQueued(before, limit),
    };
    const replay = createQueuedEventReplay({
      ledger: custom,
      queue: createMemoryEventQueue(),
      events: eventsSource([]),
      now: () => START_MS + 2 * HOUR_MS,
    });
    for (let run = 0; run < 7; run += 1)
      expect(await replay()).toMatchObject({ found: 1, unavailable: 1, givenUp: 0 });
    const queue = createMemoryEventQueue();
    const again = createQueuedEventReplay({
      ledger: custom,
      queue,
      events: eventsSource([EVENT]),
      now: () => START_MS + 2 * HOUR_MS,
    });
    for (let run = 0; run < 8; run += 1)
      expect(await again()).toMatchObject({ found: 1, enqueued: 1, givenUp: 0 });
  });
});
