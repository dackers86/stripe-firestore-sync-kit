import { describe, expect, it } from 'vitest';
import {
  EVENTS_RETENTION_DAYS,
  createBackfill,
  type EventsApi,
  type EventsListParams,
  type EventsPage,
} from '../src/backfill/backfill.js';
import { createEventProcessor, type EventHandler } from '../src/webhook/handler.js';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { FAKE_SECRET } from './support/sign.js';

const NOW = Date.parse('2026-11-19T12:00:00Z');
const NOW_S = Math.floor(NOW / 1000);
const DAY = 86_400;
const ev = (n: number, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: `evt_test_${String(n).padStart(3, '0')}`,
  type: 'customer.subscription.updated',
  livemode: false,
  created: NOW_S - n * 60,
  data: { object: { id: `sub_${String(n)}` } },
  ...over,
});

/** A fake Events API over a newest-first list: it pages with starting_after and ending_before and records every request. */
function fakeApi(all: readonly Record<string, unknown>[]) {
  const calls: EventsListParams[] = [];
  const api: EventsApi = {
    list(params) {
      calls.push(params);
      if (params.ending_before !== undefined) {
        // the page of events just newer than the cursor, still newest first
        const at = all.findIndex((e) => e['id'] === params.ending_before);
        const from = Math.max(0, at - params.limit);
        return Promise.resolve({ data: all.slice(from, at), has_more: from > 0 });
      }
      let from = 0;
      if (params.starting_after !== undefined)
        from = all.findIndex((e) => e['id'] === params.starting_after) + 1;
      const data = all.slice(from, from + params.limit);
      const page: EventsPage = { data, has_more: from + params.limit < all.length };
      return Promise.resolve(page);
    },
  };
  return { api, calls };
}

function setup(
  all: readonly Record<string, unknown>[],
  handler: EventHandler = () => Promise.resolve(),
  extra: Partial<Parameters<typeof createBackfill>[0]> = {},
) {
  const store = createMemoryEventStore();
  const seen: string[] = [];
  const process = createEventProcessor({
    endpointSecret: FAKE_SECRET,
    store,
    now: () => NOW,
    handlers: {
      'customer.subscription.updated': (e) => {
        seen.push(e.id);
        return handler(e);
      },
    },
  });
  const { api, calls } = fakeApi(all);
  const run = createBackfill({
    events: api,
    process,
    types: ['customer.subscription.updated'],
    now: () => NOW,
    ...extra,
  });
  return { store, seen, calls, run };
}

describe('createBackfill', () => {
  it('lists only undelivered events from the last 30 days, pages through them, and replays them from the oldest', async () => {
    const all = Array.from({ length: 5 }, (_, i) => ev(i + 1));
    const { run, calls, seen, store } = setup(all, undefined, { pageSize: 2 });
    const result = await run();
    expect(result).toEqual({
      listed: 5,
      applied: 5,
      skipped: 0,
      duplicates: 0,
      refused: 0,
      failed: 0,
      stopped: 'complete',
      last: { id: 'evt_test_001', created: NOW_S - 60 },
      reached: { id: 'evt_test_001', created: NOW_S - 60 },
    });
    expect(calls).toHaveLength(5);
    expect(calls[0]).toMatchObject({
      delivery_success: false,
      limit: 2,
      types: ['customer.subscription.updated'],
    });
    expect(calls[0]?.created.gte).toBe(NOW_S - EVENTS_RETENTION_DAYS * DAY + 3600);
    expect(calls.map((c) => c.starting_after)).toEqual([
      undefined,
      'evt_test_002',
      'evt_test_004',
      undefined,
      undefined,
    ]);
    expect(calls.map((c) => c.ending_before)).toEqual([
      undefined,
      undefined,
      undefined,
      'evt_test_005',
      'evt_test_003',
    ]);
    expect(seen).toEqual([
      'evt_test_005',
      'evt_test_004',
      'evt_test_003',
      'evt_test_002',
      'evt_test_001',
    ]);
    expect(store.size()).toBe(5);
  });

  it('handles a large backlog page by page, from the oldest, without fetching it all before the first event is handled', async () => {
    const all = Array.from({ length: 250 }, (_, i) => ev(i + 1));
    const { api, calls } = fakeApi(all);
    const handled: string[] = [];
    const handledAtCall: number[] = [];
    const watched: EventsApi = {
      list(params) {
        handledAtCall.push(handled.length);
        return api.list(params);
      },
    };
    const run = createBackfill({
      events: watched,
      process: (event) => {
        handled.push(event.id);
        return Promise.resolve({ status: 'recorded', outcome: 'applied' });
      },
      types: ['customer.subscription.updated'],
      now: () => NOW,
    });
    expect(await run()).toMatchObject({ listed: 250, applied: 250, stopped: 'complete' });
    expect(handled).toEqual(all.map((e) => e['id'] as string).reverse());
    // the last request is made after 100 events were handled: the second page of events was not held back for it
    expect(handledAtCall[handledAtCall.length - 1]).toBeGreaterThan(0);
    expect(
      calls.every((c) => c.starting_after === undefined || c.ending_before === undefined),
    ).toBe(true);
  });

  it('stops asking for pages once the most events of a run are recorded', async () => {
    const all = Array.from({ length: 450 }, (_, i) => ev(i + 1));
    const { run, calls, seen } = setup(all, undefined, { maxEvents: 100 });
    expect(await run()).toMatchObject({ listed: 450, applied: 100, stopped: 'max_events' });
    expect(seen).toHaveLength(100);
    // five pages to find the oldest event, one page of 100 to record: no request for the newer ones
    expect(calls.filter((c) => c.ending_before !== undefined)).toHaveLength(1);
  });

  it('keeps one order across several batches of event types', async () => {
    const types = Array.from({ length: 21 }, (_, i) => `type.${String(i)}`);
    const first = Array.from({ length: 5 }, (_, i) => ev(i * 2 + 2, { type: 'type.0' }));
    const second = Array.from({ length: 5 }, (_, i) => ev(i * 2 + 1, { type: 'type.20' }));
    const sources = [fakeApi(first), fakeApi(second)];
    const events: EventsApi = {
      list: (params) =>
        sources[params.types.length === 20 ? 0 : 1]?.api.list(params) ??
        Promise.reject(new Error('none')),
    };
    const handled: string[] = [];
    const run = createBackfill({
      events,
      process: (event) => {
        handled.push(event.id);
        return Promise.resolve({ status: 'recorded', outcome: 'applied' });
      },
      types,
      pageSize: 2,
      now: () => NOW,
    });
    expect(await run()).toMatchObject({ listed: 10, applied: 10, stopped: 'complete' });
    expect(handled).toEqual(
      Array.from({ length: 10 }, (_, i) => `evt_test_${String(10 - i).padStart(3, '0')}`),
    );
  });

  it('skips an event that was recorded before, so a second run does no work', async () => {
    const all = [ev(1), ev(2), ev(3)];
    const { run, seen } = setup(all);
    await run();
    expect(seen).toHaveLength(3);
    const again = await run();
    expect(again).toEqual({
      listed: 3,
      applied: 0,
      skipped: 0,
      duplicates: 3,
      refused: 0,
      failed: 0,
      stopped: 'complete',
      last: { id: 'evt_test_001', created: NOW_S - 60 },
      reached: { id: 'evt_test_001', created: NOW_S - 60 },
    });
    expect(seen).toHaveLength(3);
  });

  it('lists every event of the types when undeliveredOnly is false', async () => {
    const { run, calls } = setup([ev(1)], undefined, { undeliveredOnly: false });
    await run();
    expect(calls[0]).not.toHaveProperty('delivery_success');
  });

  it('reports a stop of an earlier batch of types even when the last batch completes', async () => {
    const types = Array.from({ length: 21 }, (_, i) => `type.${String(i)}`);
    const old = ev(1, { created: NOW_S - 31 * DAY });
    const calls: EventsListParams[] = [];
    const events: EventsApi = {
      list(params) {
        calls.push(params);
        const first = params.types.length === 20;
        return Promise.resolve({ data: first ? [ev(2), old] : [ev(3)], has_more: false });
      },
    };
    const { run } = setup([], undefined, { types, events });
    const result = await run();
    expect(calls).toHaveLength(2);
    expect(result.stopped).toBe('retention_limit');
    expect(result.listed).toBe(2);
  });

  it('stops at the 30 day limit and never replays an older event', async () => {
    const all = [
      ev(1),
      ev(2, { created: NOW_S - 29 * DAY }),
      ev(3, { created: NOW_S - 31 * DAY }),
      ev(4, { created: NOW_S - 32 * DAY }),
    ];
    const { run, seen, calls } = setup(all);
    const result = await run();
    expect(result.stopped).toBe('retention_limit');
    expect(seen.sort()).toEqual(['evt_test_001', 'evt_test_002']);
    expect(calls).toHaveLength(1);
  });

  it('stops at the most events asked for, and a later run continues with the rest', async () => {
    const all = Array.from({ length: 5 }, (_, i) => ev(i + 1));
    const { run, seen } = setup(all, undefined, { maxEvents: 3 });
    expect(await run()).toMatchObject({ listed: 5, applied: 3, stopped: 'max_events' });
    expect(seen).toEqual(['evt_test_005', 'evt_test_004', 'evt_test_003']);
    expect(await run()).toMatchObject({
      listed: 5,
      applied: 2,
      duplicates: 3,
      stopped: 'complete',
    });
    expect(seen).toHaveLength(5);
  });

  it('does not let failed events use up the most events of a run', async () => {
    const all = [ev(1), ev(2), ev(3)];
    const { run } = setup(
      all,
      (e) => (e.id === 'evt_test_003' ? Promise.reject(new Error('boom')) : Promise.resolve()),
      { maxEvents: 2 },
    );
    expect(await run()).toMatchObject({ applied: 2, failed: 1, stopped: 'complete' });
  });

  it('splits more than 20 event types into several requests', async () => {
    const types = Array.from({ length: 25 }, (_, i) => `type.n${String(i)}`);
    const { api, calls } = fakeApi([]);
    const run = createBackfill({
      events: api,
      process: () => Promise.resolve({ status: 'duplicate' }),
      types,
      now: () => NOW,
    });
    await run();
    expect(calls.map((c) => c.types.length)).toEqual([20, 5]);
  });

  it('refuses a live-mode event and an unusable one, counts a failed handler and keeps going', async () => {
    const all = [ev(1), ev(2, { livemode: true }), ev(3, { id: 'bad id' }), ev(4)];
    let first = true;
    const { run, store } = setup(all, () => {
      if (first) {
        first = false;
        return Promise.reject(new Error('boom'));
      }
      return Promise.resolve();
    });
    const result = await run();
    expect(result).toEqual({
      listed: 4,
      applied: 1,
      skipped: 0,
      duplicates: 0,
      refused: 2,
      failed: 1,
      stopped: 'complete',
      reached: { id: 'evt_test_001', created: NOW_S - 60 },
    });
    expect(store.size()).toBe(1);
    expect((await run()).applied).toBe(1); // the failed event is replayed on the next run
  });

  it('counts a handler skip as skipped and an event with no handler as skipped', async () => {
    const all = [ev(1), ev(2, { type: 'other.type' })];
    const { run } = setup(all, () => Promise.resolve({ skipped: 'no_uid' }), {});
    expect(await run()).toMatchObject({ applied: 0, skipped: 2, listed: 2 });
  });

  it('rejects with a fixed message, without Stripe text, when the Events API fails', async () => {
    const api: EventsApi = {
      list: () => Promise.reject(new Error('secret sk_test_leak in message')),
    };
    const run = createBackfill({
      events: api,
      process: () => Promise.resolve({ status: 'duplicate' }),
      types: ['a.b'],
      now: () => NOW,
    });
    await expect(run()).rejects.toThrow(/^events_list_failed$/);
  });

  it('refuses bad options', () => {
    const base = {
      events: fakeApi([]).api,
      process: () => Promise.resolve({ status: 'duplicate' } as const),
    };
    expect(() => createBackfill({ ...base, types: [] })).toThrow(RangeError);
    expect(() => createBackfill({ ...base, types: ['a.b'], pageSize: 0 })).toThrow(RangeError);
    expect(() => createBackfill({ ...base, types: ['a.b'], pageSize: 101 })).toThrow(RangeError);
    expect(() => createBackfill({ ...base, types: ['a.b'], maxEvents: 0 })).toThrow(RangeError);
  });
});

describe('createBackfill when events keep failing', () => {
  const failing = () => Promise.reject(new Error('down'));

  it('stops after 100 failures in a row by default', async () => {
    const all = Array.from({ length: 150 }, (_, i) => ev(i + 1));
    const { run, seen } = setup(all, failing);
    await expect(run()).resolves.toMatchObject({
      listed: 150,
      failed: 100,
      stopped: 'max_failures',
    });
    expect(seen).toHaveLength(100);
  });

  it('counts only failures in a row, so scattered failures do not stop a run', async () => {
    const all = Array.from({ length: 10 }, (_, i) => ev(i + 1));
    let calls = 0;
    const { run } = setup(all, () => (++calls % 3 === 0 ? Promise.resolve() : failing()), {
      maxFailures: 3,
    });
    await expect(run()).resolves.toMatchObject({ applied: 3, failed: 7, stopped: 'complete' });
  });

  it('refuses a maxFailures that is not a whole number of at least 1', () => {
    for (const maxFailures of [0, 1.5, Number.NaN]) {
      expect(() => setup([], undefined, { maxFailures })).toThrow(RangeError);
    }
  });
});
