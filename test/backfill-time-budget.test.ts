import { describe, expect, it } from 'vitest';
import {
  createBackfill,
  type BackfillOptions,
  type EventsApi,
  type EventsListParams,
  type EventsPage,
} from '../src/backfill/backfill.js';
import { createEventProcessor } from '../src/webhook/handler.js';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { FAKE_SECRET } from './support/sign.js';

const START = Date.parse('2026-11-19T12:00:00Z');
const START_S = Math.floor(START / 1000);

/** Event `n`: the larger the number, the older it is (n minutes before the start). */
const ev = (n: number): Record<string, unknown> => ({
  id: `evt_test_${String(n).padStart(3, '0')}`,
  type: 'customer.subscription.updated',
  livemode: false,
  created: START_S - n * 60,
  data: { object: { id: `sub_${String(n)}` } },
});

/** A backfill over a fake Events API, with a clock that moves a set time for each request and each event handled. */
function setup(
  count: number,
  cost: { request: number; handle: number },
  extra: Partial<BackfillOptions> = {},
  store = createMemoryEventStore(),
) {
  const all = Array.from({ length: count }, (_unused, i) => ev(i + 1));
  let clock = START;
  const seen: string[] = [];
  const calls: EventsListParams[] = [];
  const api: EventsApi = {
    list(params) {
      calls.push(params);
      clock += cost.request;
      const inRange = all.filter((e) => (e['created'] as number) >= params.created.gte);
      if (params.ending_before !== undefined) {
        const at = inRange.findIndex((e) => e['id'] === params.ending_before);
        const from = Math.max(0, at - params.limit);
        return Promise.resolve({ data: inRange.slice(from, at), has_more: from > 0 });
      }
      const from =
        params.starting_after === undefined
          ? 0
          : inRange.findIndex((e) => e['id'] === params.starting_after) + 1;
      const page: EventsPage = {
        data: inRange.slice(from, from + params.limit),
        has_more: from + params.limit < inRange.length,
      };
      return Promise.resolve(page);
    },
  };
  const process = createEventProcessor({
    endpointSecret: FAKE_SECRET,
    store,
    now: () => START,
    handlers: {
      'customer.subscription.updated': (e) => {
        clock += cost.handle;
        seen.push(e.id);
        return Promise.resolve();
      },
    },
  });
  const run = createBackfill({
    events: api,
    process,
    types: ['customer.subscription.updated'],
    pageSize: 10,
    now: () => clock,
    ...extra,
  });
  return { run, seen, calls, store, restart: () => (clock = START) };
}

describe('a time budget for a backfill run', () => {
  it('stops while handling events, with its own reason, and `last` is where to go on', async () => {
    const t = setup(30, { request: 1, handle: 100 }, { timeBudgetMs: 450 });
    const first = await t.run();
    expect(first.stopped).toBe('time_limit');
    expect(first.applied).toBe(5);
    expect(t.seen).toHaveLength(5);
    expect(first.last).toEqual({ id: t.seen[4], created: expect.any(Number) as number });
    // the next run goes on from `last` and a fresh budget; nothing is handled twice
    t.restart();
    const second = await createResume(t, first.last);
    expect(second.applied).toBe(5);
    expect(new Set(t.seen).size).toBe(t.seen.length);
  });

  it('stops while paging to the oldest event, handles nothing, and says so', async () => {
    const t = setup(100, { request: 100, handle: 0 }, { timeBudgetMs: 350 });
    const result = await t.run();
    expect(result.stopped).toBe('time_limit');
    expect(result.applied).toBe(0);
    expect(t.seen).toEqual([]);
    expect(t.calls).toHaveLength(4);
    expect(result.last).toBeUndefined();
  });

  it('stops while paging back towards the newest events', async () => {
    const t = setup(30, { request: 100, handle: 0 }, { timeBudgetMs: 350 });
    const result = await t.run();
    expect(result.stopped).toBe('time_limit');
    expect(t.calls.some((call) => call.ending_before !== undefined)).toBe(true);
    expect(result.applied).toBeGreaterThan(0);
    expect(result.applied).toBeLessThan(30);
  });

  it('does nothing different when the budget is not reached, or not set', async () => {
    const roomy = await setup(25, { request: 1, handle: 1 }, { timeBudgetMs: 600_000 }).run();
    expect(roomy).toMatchObject({ stopped: 'complete', applied: 25 });
    const plain = await setup(25, { request: 1_000_000, handle: 1_000_000 }).run();
    expect(plain).toMatchObject({ stopped: 'complete', applied: 25 });
  });

  it('keeps the other reasons when they come first', async () => {
    const limited = await setup(
      25,
      { request: 1, handle: 1 },
      { timeBudgetMs: 600_000, maxEvents: 3 },
    ).run();
    expect(limited.stopped).toBe('max_events');
  });

  it('refuses a budget that is not a whole number of milliseconds of at least 1', () => {
    for (const bad of [0, -5, 1.5, Number.NaN, '5', null]) {
      expect(
        () => setup(1, { request: 1, handle: 1 }, { timeBudgetMs: bad as never }),
        String(bad),
      ).toThrow('timeBudgetMs must be a whole number of at least 1');
    }
  });
});

/** Runs the same backfill again from where the run before ended. */
function createResume(
  t: ReturnType<typeof setup>,
  resumeAfter: { id: string; created: number } | undefined,
) {
  const again = setup(
    30,
    { request: 1, handle: 100 },
    { timeBudgetMs: 450, ...(resumeAfter === undefined ? {} : { resumeAfter }) },
    t.store,
  );
  // the second run handles through the same store, so the events of the first run are duplicates if listed again
  return again.run().then((result) => {
    t.seen.push(...again.seen);
    return result;
  });
}
