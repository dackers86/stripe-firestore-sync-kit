import { describe, expect, it } from 'vitest';
import {
  createBackfill,
  type EventsApi,
  type EventsListParams,
  type EventsPage,
} from '../src/backfill/backfill.js';
import { createEventProcessor, type EventHandler } from '../src/webhook/handler.js';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { FAKE_SECRET } from './support/sign.js';

// A handler added after events were already delivered. The events that arrived while the app had no invoice handler are recorded as
// skipped, so a backfill with the new handler treats them as duplicates. The workaround in operations.md is a processor with only the new
// handlers and a second store (a second event collection), which runs them again.

const NOW = Date.parse('2026-11-19T12:00:00Z');
const NOW_S = Math.floor(NOW / 1000);
const ev = (n: number, type: string): Record<string, unknown> => ({
  id: `evt_added_${String(n).padStart(3, '0')}`,
  type,
  livemode: false,
  created: NOW_S - n * 60,
  data: { object: { id: `obj_${String(n)}` } },
});

// Newest first, as the Events API lists them.
const ALL = [
  ev(1, 'customer.subscription.updated'),
  ev(2, 'invoice.paid'),
  ev(3, 'customer.subscription.updated'),
  ev(4, 'invoice.paid'),
];

/** A fake Events API over a newest-first list: it pages with starting_after and ending_before. */
function fakeApi(everything: readonly Record<string, unknown>[]): EventsApi {
  return {
    list(params: EventsListParams) {
      const all = everything.filter((e) => params.types.includes(String(e['type'])));
      if (params.ending_before !== undefined) {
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
}

describe('a handler added after its events were delivered', () => {
  it('the events delivered before the handler existed are duplicates for a backfill with the same store', async () => {
    const store = createMemoryEventStore();
    const subscriptionCalls: string[] = [];
    const invoiceCalls: string[] = [];
    const recordSubscription: EventHandler = (e) => {
      subscriptionCalls.push(e.id);
      return Promise.resolve();
    };
    const recordInvoice: EventHandler = (e) => {
      invoiceCalls.push(e.id);
      return Promise.resolve();
    };

    // Deliveries while the app had only the subscription handler.
    const before = createEventProcessor({
      endpointSecret: FAKE_SECRET,
      store,
      now: () => NOW,
      handlers: { 'customer.subscription.updated': recordSubscription },
    });
    const first = await createBackfill({
      events: fakeApi(ALL),
      process: before,
      types: ['customer.subscription.updated', 'invoice.paid'],
      undeliveredOnly: false,
      now: () => NOW,
    })();
    expect(subscriptionCalls.sort()).toEqual(['evt_added_001', 'evt_added_003']);
    expect(first.skipped).toBe(2);

    // The app adds the invoice handler and backfills with the same store: the invoice events are already recorded.
    const after = createEventProcessor({
      endpointSecret: FAKE_SECRET,
      store,
      now: () => NOW,
      handlers: {
        'customer.subscription.updated': recordSubscription,
        'invoice.paid': recordInvoice,
      },
    });
    const run = createBackfill({
      events: fakeApi(ALL),
      process: after,
      types: ['invoice.paid'],
      undeliveredOnly: false,
      now: () => NOW,
    });
    const result = await run();
    expect(invoiceCalls).toEqual([]);
    expect(result.duplicates).toBe(2);
    expect(result.applied).toBe(0);
  });

  it('a processor with only the new handler and a second store runs them for the events of the last 30 days', async () => {
    const secondStore = createMemoryEventStore();
    const invoiceCalls: string[] = [];
    const subscriptionCalls: string[] = [];
    const processor = createEventProcessor({
      endpointSecret: FAKE_SECRET,
      store: secondStore,
      now: () => NOW,
      handlers: {
        'invoice.paid': (e) => {
          invoiceCalls.push(e.id);
          return Promise.resolve();
        },
      },
    });
    const run = createBackfill({
      events: fakeApi(ALL),
      process: processor,
      types: ['invoice.paid'],
      undeliveredOnly: false,
      now: () => NOW,
    });
    const result = await run();
    expect(invoiceCalls.sort()).toEqual(['evt_added_002', 'evt_added_004']);
    expect(subscriptionCalls).toEqual([]);
    expect(result.applied).toBe(2);
    expect(result.duplicates).toBe(0);

    // A second run on the same store finds them recorded, so nothing runs twice.
    const again = await run();
    expect(invoiceCalls).toHaveLength(2);
    expect(again.duplicates).toBe(2);
  });
});
