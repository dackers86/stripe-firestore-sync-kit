import { describe, expect, it } from 'vitest';
import { createBackfill, type EventsApi } from '../../src/backfill/backfill.js';
import { createFirestoreSubscriptionStore } from '../../src/subscriptions/firestore-store.js';
import { createSubscriptionHandlers } from '../../src/subscriptions/sync.js';
import type { SubscriptionSnapshot } from '../../src/subscriptions/types.js';
import { createEventProcessor } from '../../src/webhook/handler.js';
import { createFirestoreEventStore } from '../../src/webhook/firestore-store.js';
import { FAKE_SECRET } from '../support/sign.js';
import { emulatorDb, uniqueCollection } from './support.js';

const NOW = Date.parse('2026-11-19T12:00:00Z');
const NOW_S = Math.floor(NOW / 1000);

const snapshot = (n: number): SubscriptionSnapshot => ({
  id: `sub_test_${String(n)}`,
  customerId: `cus_test_${String(n)}`,
  uid: `user_${String(n)}`,
  status: 'active',
  priceIds: ['price_test_1'],
  currentPeriodEnd: 1_800_000_000,
  cancelAtPeriodEnd: false,
  livemode: false,
});

/** Three missed subscription events, as the Events API would list them (newest first). */
const MISSED = [3, 2, 1].map((n) => ({
  id: `evt_test_${String(n)}`,
  type: 'customer.subscription.updated',
  livemode: false,
  created: NOW_S - n * 600,
  data: { object: { id: `sub_test_${String(n)}`, object: 'subscription' } },
}));

describe('backfill on the emulator', () => {
  it('replays missed events through the real stores, and running it again changes no document', async () => {
    const db = emulatorDb();
    const events = uniqueCollection('events');
    const subs = uniqueCollection('subs');
    const process = createEventProcessor({
      endpointSecret: FAKE_SECRET,
      store: createFirestoreEventStore(db, { collection: events }),
      now: () => NOW,
      handlers: createSubscriptionHandlers({
        erased: false,
        source: { retrieve: (id) => Promise.resolve(snapshot(Number(id.split('_').pop()))) },
        store: createFirestoreSubscriptionStore(db, { collection: subs }),
        now: () => NOW,
      }),
    });
    const api: EventsApi = { list: () => Promise.resolve({ data: MISSED, has_more: false }) };
    const run = createBackfill({
      events: api,
      process,
      types: ['customer.subscription.updated'],
      now: () => NOW,
    });

    const read = async () => {
      const out: Record<string, unknown> = {};
      for (const name of [events, subs]) {
        for (const doc of (await db.collection(name).get()).docs)
          out[`${name}/${doc.id}`] = doc.data();
      }
      return JSON.stringify(out, Object.keys(out).sort());
    };

    const { last, reached, ...counts } = await run();
    expect(last?.id).toEqual(expect.any(String));
    expect(reached).toEqual(last);
    expect(counts).toEqual({
      listed: 3,
      applied: 3,
      skipped: 0,
      duplicates: 0,
      refused: 0,
      failed: 0,
      stopped: 'complete',
    });
    expect((await db.collection(subs).get()).size).toBe(3);
    expect((await db.collection(events).get()).size).toBe(3);
    const before = await read();

    const { last: again, reached: againReached, ...againCounts } = await run();
    expect(again?.id).toEqual(expect.any(String));
    expect(againReached).toEqual(again);
    expect(againCounts).toEqual({
      listed: 3,
      applied: 0,
      skipped: 0,
      duplicates: 3,
      refused: 0,
      failed: 0,
      stopped: 'complete',
    });
    expect(await read()).toBe(before);
  });

  it('records nothing for an event whose fetch fails, and a later run recovers it', async () => {
    const db = emulatorDb();
    const events = uniqueCollection('events');
    const subs = uniqueCollection('subs');
    let fail = true;
    const process = createEventProcessor({
      endpointSecret: FAKE_SECRET,
      store: createFirestoreEventStore(db, { collection: events }),
      now: () => NOW,
      handlers: createSubscriptionHandlers({
        erased: false,
        source: {
          retrieve: () =>
            fail ? Promise.reject(new Error('network')) : Promise.resolve(snapshot(1)),
        },
        store: createFirestoreSubscriptionStore(db, { collection: subs }),
        now: () => NOW,
      }),
    });
    const run = createBackfill({
      events: { list: () => Promise.resolve({ data: [MISSED[2] ?? {}], has_more: false }) },
      process,
      types: ['customer.subscription.updated'],
      now: () => NOW,
    });
    expect(await run()).toMatchObject({ applied: 0, failed: 1 });
    expect((await db.collection(events).get()).size).toBe(0);
    fail = false;
    expect(await run()).toMatchObject({ applied: 1, failed: 0 });
    expect((await db.collection(subs).get()).size).toBe(1);
  });
});
