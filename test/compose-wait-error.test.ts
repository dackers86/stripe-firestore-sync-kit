import { describe, expect, it } from 'vitest';
import {
  composeHandlers,
  createEventWorker,
  createMemoryEventLedger,
  createMemoryEventQueue,
  createQueuedEventReplay,
  EventWaitError,
  type LogEntry,
} from '../src/index.js';
import { eventBody } from './support/sign.js';

const TYPE = 'customer.subscription.updated';
const EVENT = { id: 'evt_test_1', type: TYPE, livemode: false, data: {} };
const wait = () => Promise.reject(new EventWaitError('not yet'));
const fail = () => Promise.reject(new Error('real failure'));

describe('composed handlers where one waits and another fails', () => {
  it('throws the real error when the waiting handler comes first', async () => {
    const handlers = composeHandlers({ [TYPE]: wait }, { [TYPE]: fail });
    const error = await handlers[TYPE]?.(EVENT).catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(EventWaitError);
    expect((error as Error).message).toBe('real failure');
  });

  it('throws the real error when the waiting handler comes last', async () => {
    const handlers = composeHandlers({ [TYPE]: fail }, { [TYPE]: wait });
    const error = await handlers[TYPE]?.(EVENT).catch((e: unknown) => e);
    expect((error as Error).message).toBe('real failure');
  });

  it('throws the first real error when several fail, and the first wait when all wait', async () => {
    const first = composeHandlers(
      { [TYPE]: wait },
      { [TYPE]: () => Promise.reject(new Error('one')) },
      { [TYPE]: () => Promise.reject(new Error('two')) },
    );
    await expect(first[TYPE]?.(EVENT)).rejects.toThrow('one');
    const waits = composeHandlers(
      { [TYPE]: () => Promise.reject(new EventWaitError('first wait')) },
      { [TYPE]: () => Promise.reject(new EventWaitError('second wait')) },
    );
    await expect(waits[TYPE]?.(EVENT)).rejects.toThrow('first wait');
  });

  it('is logged as a failure by the worker, and the replay gives the event up instead of waiting', async () => {
    const ledger = createMemoryEventLedger();
    const queue = createMemoryEventQueue();
    const logs: LogEntry[] = [];
    let nowMs = Date.parse('2026-11-20T12:00:00Z');
    const worker = createEventWorker({
      ledger,
      handlers: composeHandlers({ [TYPE]: wait }, { [TYPE]: fail }),
      log: (entry) => logs.push(entry),
      now: () => nowMs,
    });
    const replay = createQueuedEventReplay({
      ledger,
      queue,
      events: {
        mode: 'test',
        retrieve: () => Promise.resolve({ ...(JSON.parse(eventBody()) as object), id: 'evt_a' }),
      },
      now: () => nowMs,
      log: (entry) => logs.push(entry),
    });
    await ledger.reserve({
      id: 'evt_a',
      type: TYPE,
      receivedAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + 30 * 24 * 3_600_000).toISOString(),
    });
    for (let hour = 0; hour < 72; hour += 1) {
      nowMs += 3_600_000;
      await replay();
      for (let job = queue.take(); job !== undefined; job = queue.take()) {
        await worker(job).catch(() => undefined);
      }
    }
    expect(logs.filter((l) => l.code === 'event_waiting')).toEqual([]);
    expect(logs.filter((l) => l.code === 'processing_failed').length).toBeGreaterThan(0);
    expect(logs.filter((l) => l.code === 'replay_given_up')).toHaveLength(1);
  });
});
