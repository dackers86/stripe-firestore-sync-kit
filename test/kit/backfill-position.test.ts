import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runBackfill } from '../../src/kit/backfill.js';
import { STUCK_RUNS } from '../../src/kit/backfill-state.js';
import { FAKE_SECRET } from '../support/sign.js';
import { createFakeClients } from './support/fake-clients.js';
import { createFakeDb } from './support/fake-db.js';

const env = {
  STRIPE_API_KEY: ['sk', 'test', 'x'.repeat(24)].join('_'),
  STRIPE_WEBHOOK_SECRET: FAKE_SECRET,
  ERASED_MARK_KEY: 'made-up-erasure-key-for-tests',
  EVENT_RETENTION_DAYS: '30',
};
const DAY_MS = 86_400_000;
const STATE = 'stripeBackfillState/position';

let base = 0;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-20T12:00:00Z'));
  base = Math.floor(Date.now() / 1000);
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

/** Event `n`: the larger the number, the older it is. */
const event = (n: number) => ({
  id: `evt_test_${String(n).padStart(3, '0')}`,
  type: 'payment_intent.succeeded',
  livemode: false,
  created: base - 3600 * n,
  data: { object: { id: `pi_test_${String(n).padStart(4, '0')}` } },
});

/** A kit run over a fake Events API that answers like Stripe for `created.gte`, newest first. */
function setup(events: readonly ReturnType<typeof event>[], failing: readonly string[] = []) {
  const db = createFakeDb();
  const logs: Record<string, unknown>[] = [];
  const asked: { created: { gte: number } }[] = [];
  const fake = createFakeClients().clients;
  const use = {
    database: () => db,
    clients: {
      ...fake,
      payments: (key: string) => {
        const real = fake.payments(key);
        return {
          ...real,
          paymentIntents: {
            retrieve: (id: string) =>
              failing.includes(id)
                ? Promise.reject(new Error('down'))
                : real.paymentIntents.retrieve(id),
          },
        };
      },
    },
    log: (entry: unknown) => logs.push(entry as Record<string, unknown>),
    events: () => ({
      list(params: { created: { gte: number }; types: readonly string[] }) {
        asked.push(params);
        const data = events
          .filter((one) => one.created >= params.created.gte && params.types.includes(one.type))
          .sort((a, b) => b.created - a.created);
        return Promise.resolve({ data, has_more: false });
      },
    }),
  } as unknown as Parameters<typeof runBackfill>[0];
  return { db, logs, asked, use };
}

describe('the position of the scheduled backfill', () => {
  it('stores where a run got to and starts the next run there', async () => {
    const { db, asked, use } = setup([event(3), event(2), event(1)]);
    await runBackfill(use);
    expect(db.docs.get(STATE)).toMatchObject({
      last: { id: 'evt_test_001', created: event(1).created },
      passDone: true,
      stuckRuns: 0,
    });
    asked.length = 0;
    await runBackfill(use);
    expect(asked[0]?.created.gte).toBe(event(1).created);
  });

  it('stores an id, a time and counters only, never an event body', async () => {
    const { db, use } = setup([event(2), event(1)]);
    await runBackfill(use);
    expect(Object.keys(db.docs.get(STATE) ?? {}).sort()).toEqual([
      'last',
      'mode',
      'passDone',
      'passStartedAt',
      'stuckRuns',
    ]);
    expect(JSON.stringify(db.docs.get(STATE))).not.toContain('pi_test');
  });

  it('does a full pass again a day after the last one began', async () => {
    const { asked, use } = setup([event(3), event(2), event(1)]);
    await runBackfill(use);
    vi.setSystemTime(Date.now() + DAY_MS + 60_000);
    asked.length = 0;
    await runBackfill(use);
    expect(asked[0]?.created.gte).toBeLessThan(event(3).created);
  });

  it('does not hold the position for ever for an event that always fails', async () => {
    const { db, logs, use } = setup([event(3), event(2), event(1)], ['pi_test_0002']);
    await runBackfill(use);
    // handled oldest first: event 3, then event 2 fails, then event 1
    expect(db.docs.get(STATE)).toMatchObject({ last: { id: 'evt_test_003' }, stuckRuns: 0 });
    for (let run = 1; run <= STUCK_RUNS; run += 1) await runBackfill(use);
    expect(db.docs.get(STATE)).toMatchObject({ last: { id: 'evt_test_001' }, stuckRuns: 0 });
    expect(logs.filter((entry) => entry['code'] === 'backfill_gave_up')).toEqual([
      { code: 'backfill_gave_up' },
    ]);
  });

  it('keeps the position of a failing event until it has failed the set number of runs', async () => {
    const { db, logs, use } = setup([event(3), event(2), event(1)], ['pi_test_0002']);
    for (let run = 1; run <= STUCK_RUNS; run += 1) await runBackfill(use);
    expect(db.docs.get(STATE)).toMatchObject({ last: { id: 'evt_test_003' } });
    expect(logs.some((entry) => entry['code'] === 'backfill_gave_up')).toBe(false);
  });

  it('starts a full pass, and throws nothing, when the stored state is not usable', async () => {
    const { db, asked, use } = setup([event(2), event(1)]);
    db.docs.set(STATE, { last: 'evt_x', passDone: 'yes' });
    await runBackfill(use);
    expect(asked[0]?.created.gte).toBeLessThan(event(2).created);
    expect(db.docs.get(STATE)).toMatchObject({ last: { id: 'evt_test_001' } });
  });

  it('starts a full pass when the stored position was written under a key of the other mode', async () => {
    const { db, asked, use } = setup([event(3), event(2), event(1)]);
    await runBackfill(use);
    expect(db.docs.get(STATE)).toMatchObject({ mode: 'test' });
    vi.stubEnv('STRIPE_API_KEY', ['sk', 'live', 'x'.repeat(24)].join('_'));
    asked.length = 0;
    await runBackfill(use);
    expect(asked[0]?.created.gte).toBeLessThan(event(3).created);
    expect(db.docs.get(STATE)).toMatchObject({ mode: 'live' });
  });

  it('starts a full pass when the stored position has no mode', async () => {
    const { db, asked, use } = setup([event(2), event(1)]);
    db.docs.set(STATE, {
      last: { id: 'evt_test_001', created: event(1).created },
      passStartedAt: Date.now(),
      passDone: true,
      stuckRuns: 0,
    });
    await runBackfill(use);
    expect(asked[0]?.created.gte).toBeLessThan(event(2).created);
  });

  it('logs its summary before it writes the position', async () => {
    const { db, logs, use } = setup([event(1)]);
    const order: string[] = [];
    const run = {
      ...use,
      log: (entry: unknown) => {
        if ((entry as { code: string }).code === 'backfill')
          order.push(`log:${String(db.docs.has(STATE))}`);
        logs.push(entry as Record<string, unknown>);
      },
    } as typeof use;
    await runBackfill(run);
    expect(order).toEqual(['log:false']);
  });
});
