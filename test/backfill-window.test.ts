import { describe, expect, it } from 'vitest';
import {
  createBackfill,
  type EventsApi,
  type EventsListParams,
  type EventsPage,
} from '../src/backfill/backfill.js';
import { createEventProcessor } from '../src/webhook/handler.js';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { FAKE_SECRET } from './support/sign.js';

const NOW = Date.parse('2026-11-19T12:00:00Z');
const NOW_S = Math.floor(NOW / 1000);
const MINUTE = 60;

/** Event `n`: the larger the number, the older it is (n minutes before now). */
const ev = (n: number): Record<string, unknown> => ({
  id: `evt_test_${String(n).padStart(3, '0')}`,
  type: 'customer.subscription.updated',
  livemode: false,
  created: NOW_S - n * MINUTE,
  data: { object: { id: `sub_${String(n)}` } },
});

/** A fake Events API over a newest-first list that answers like Stripe for `created.gte` and `created.lte`, and records every request. */
function fakeApi(all: readonly Record<string, unknown>[]) {
  const calls: EventsListParams[] = [];
  const api: EventsApi = {
    list(params) {
      calls.push(params);
      const inRange = all.filter((e) => {
        const created = e['created'] as number;
        return created >= params.created.gte && created <= (params.created.lte ?? Infinity);
      });
      if (params.ending_before !== undefined) {
        const at = inRange.findIndex((e) => e['id'] === params.ending_before);
        const from = Math.max(0, at - params.limit);
        return Promise.resolve({ data: inRange.slice(from, at), has_more: from > 0 });
      }
      let from = 0;
      if (params.starting_after !== undefined)
        from = inRange.findIndex((e) => e['id'] === params.starting_after) + 1;
      const page: EventsPage = {
        data: inRange.slice(from, from + params.limit),
        has_more: from + params.limit < inRange.length,
      };
      return Promise.resolve(page);
    },
  };
  return { api, calls };
}

function setup(
  all: readonly Record<string, unknown>[],
  extra: Partial<Parameters<typeof createBackfill>[0]> = {},
  fail: (id: string) => boolean = () => false,
) {
  const seen: string[] = [];
  const process = createEventProcessor({
    endpointSecret: FAKE_SECRET,
    store: createMemoryEventStore(),
    now: () => NOW,
    handlers: {
      'customer.subscription.updated': (e) => {
        if (fail(e.id)) return Promise.reject(new Error('down'));
        seen.push(e.id);
        return Promise.resolve();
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
  return { seen, calls, run };
}

describe('limiting a backfill run in time', () => {
  const all = Array.from({ length: 10 }, (_unused, i) => ev(i + 1));

  it('asks only for events created from `since` and up to `until`, and handles only those', async () => {
    const since = NOW_S - 8 * MINUTE;
    const until = NOW_S - 4 * MINUTE;
    const { run, calls, seen } = setup(all, { since, until, undeliveredOnly: false });
    const result = await run();
    expect(seen).toEqual([
      'evt_test_008',
      'evt_test_007',
      'evt_test_006',
      'evt_test_005',
      'evt_test_004',
    ]);
    expect(result).toMatchObject({ listed: 5, applied: 5, stopped: 'complete' });
    expect(calls.every((c) => c.created.gte === since && c.created.lte === until)).toBe(true);
  });

  it('never goes back past the 30 days Stripe keeps, whatever `since` says', async () => {
    const { run, calls } = setup(all, { since: 1 });
    await run();
    expect(calls[0]?.created.gte).toBeGreaterThan(NOW_S - 30 * 86_400);
  });

  it('leaves `until` out of the request when it is not given', async () => {
    const { run, calls } = setup(all);
    await run();
    expect(calls.every((c) => c.created.lte === undefined)).toBe(true);
  });

  it('refuses a window that is not whole seconds, or that ends before it starts', () => {
    const base = {
      events: fakeApi([]).api,
      process: () => Promise.reject(new Error('no')),
      types: ['a.b'],
    };
    expect(() => createBackfill({ ...base, since: 1.5 })).toThrow(RangeError);
    expect(() => createBackfill({ ...base, until: -1 })).toThrow(RangeError);
    expect(() => createBackfill({ ...base, since: 100, until: 99 })).toThrow(RangeError);
  });
});

describe('resuming a backfill run', () => {
  const all = Array.from({ length: 10 }, (_unused, i) => ev(i + 1));

  it('returns the last event it handled, and the next run starts from it', async () => {
    const first = setup(all, { maxEvents: 4 });
    const one = await first.run();
    expect(one).toMatchObject({ applied: 4, stopped: 'max_events' });
    expect(one.last).toEqual({ id: 'evt_test_007', created: NOW_S - 7 * MINUTE });

    const next = setup(all, {
      ...(one.last === undefined ? {} : { resumeAfter: one.last }),
      maxEvents: 4,
    });
    const two = await next.run();
    expect(next.seen).toEqual(['evt_test_006', 'evt_test_005', 'evt_test_004', 'evt_test_003']);
    expect(next.calls[0]?.created.gte).toBe(NOW_S - 7 * MINUTE);
    expect(two.last).toEqual({ id: 'evt_test_003', created: NOW_S - 3 * MINUTE });
    // The run before it handled nothing twice: it counts only the events it handled.
    expect(two).toMatchObject({ listed: 7, duplicates: 0 });
  });

  it('skips the events of the same second that come before the last one in id order', async () => {
    const same = [
      { ...ev(1), id: 'evt_c', created: NOW_S - 60 },
      { ...ev(2), id: 'evt_b', created: NOW_S - 60 },
      { ...ev(3), id: 'evt_a', created: NOW_S - 60 },
    ];
    const t = setup(same, { resumeAfter: { id: 'evt_b', created: NOW_S - 60 } });
    await t.run();
    expect(t.seen).toEqual(['evt_c']);
  });

  it('does not move the last event past a failed one', async () => {
    const t = setup(all, {}, (id) => id === 'evt_test_008');
    const result = await t.run();
    expect(result).toMatchObject({ failed: 1, applied: 9 });
    expect(result.last).toEqual({ id: 'evt_test_009', created: NOW_S - 9 * MINUTE });
  });

  it('gives no last event when nothing was handled, and keeps the one it was given', async () => {
    const resumeAfter = { id: 'evt_test_001', created: NOW_S - MINUTE };
    const t = setup(all, { resumeAfter });
    const result = await t.run();
    expect(result.listed).toBeGreaterThan(0);
    expect(result.applied).toBe(0);
    expect(result.last).toEqual(resumeAfter);
  });

  it('refuses a resume point that is not an id and a time', () => {
    const base = {
      events: fakeApi([]).api,
      process: () => Promise.reject(new Error('no')),
      types: ['a.b'],
    };
    expect(() => createBackfill({ ...base, resumeAfter: { id: '', created: 5 } })).toThrow(
      RangeError,
    );
    expect(() => createBackfill({ ...base, resumeAfter: { id: 'evt_1', created: 1.5 } })).toThrow(
      RangeError,
    );
  });
});
