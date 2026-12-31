import { afterEach, describe, expect, it, vi } from 'vitest';
import { runBackfill } from '../../src/kit/backfill.js';
import { FAKE_SECRET } from '../support/sign.js';
import { createFakeDb } from './support/fake-db.js';
import { createFakeClients } from './support/fake-clients.js';

const env = {
  STRIPE_API_KEY: ['sk', 'test', 'x'.repeat(24)].join('_'),
  STRIPE_WEBHOOK_SECRET: FAKE_SECRET,
  ERASED_MARK_KEY: 'made-up-erasure-key-for-tests',
  EVENT_RETENTION_DAYS: '30',
};
const stub = (change: Record<string, string | undefined> = {}) => {
  for (const [name, value] of Object.entries({ ...env, ...change })) vi.stubEnv(name, value);
};
afterEach(() => {
  vi.unstubAllEnvs();
});

const event = (n: number, type = 'payment_intent.succeeded') => ({
  id: `evt_test_${String(n).padStart(3, '0')}`,
  type,
  livemode: false,
  created: Math.floor(Date.now() / 1000) - 60 * n,
  data: { object: { id: `pi_test_${String(n).padStart(4, '0')}` } },
});

function setup(events: readonly Record<string, unknown>[]) {
  const db = createFakeDb();
  const logs: Record<string, unknown>[] = [];
  const asked: unknown[] = [];
  const database = vi.fn(() => db);
  const use = {
    database,
    clients: createFakeClients().clients,
    log: (entry: unknown) => logs.push(entry as Record<string, unknown>),
    events: () => ({
      list(params: { types: readonly string[] }) {
        asked.push(params);
        // Like Stripe, answer only the types that were asked for.
        const data = events.filter((one) => params.types.includes(one['type'] as string));
        return Promise.resolve({ data, has_more: false });
      },
    }),
  };
  return { db, logs, asked, database, use };
}

describe('the scheduled backfill of the kit', () => {
  it('applies what Stripe lists as undelivered and logs the counts', async () => {
    stub();
    const { db, logs, asked, use } = setup([event(2), event(1)]);
    await runBackfill(use);
    expect(db.docs.has('stripePayments/pi_test_0001')).toBe(true);
    expect(db.docs.has('stripePayments/pi_test_0002')).toBe(true);
    expect(logs.at(-1)).toEqual({
      code: 'backfill',
      listed: 2,
      applied: 2,
      duplicates: 0,
      failed: 0,
      stopped: 'complete',
    });
    expect(asked[0]).toMatchObject({ delivery_success: false });
  });

  it('stops cleanly after about 480 seconds, so the summary is logged before the platform limit', async () => {
    stub();
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { logs, use } = setup([event(2), event(1)]);
      let calls = 0;
      const slow = {
        ...use,
        events: () => ({
          list: () => {
            calls += 1;
            // a run that ignores its time would page for ever: end the test instead
            if (calls > 3) return Promise.reject(new Error('paged past the time limit'));
            vi.setSystemTime(Date.now() + 481_000);
            return Promise.resolve({ data: [event(2), event(1)], has_more: true });
          },
        }),
      } as unknown as typeof use;
      await runBackfill(slow);
      expect(logs.at(-1)).toMatchObject({ code: 'backfill', applied: 0, stopped: 'time_limit' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not stop a run that stays inside 480 seconds', async () => {
    stub();
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { logs, use } = setup([event(2), event(1)]);
      let slowed = false;
      const quick = {
        ...use,
        events: () => ({
          list: () => {
            // the first request takes 479 seconds, the others no time
            if (!slowed) vi.setSystemTime(Date.now() + 479_000);
            slowed = true;
            return Promise.resolve({ data: [event(2), event(1)], has_more: false });
          },
        }),
      } as unknown as typeof use;
      await runBackfill(quick);
      expect(logs.at(-1)).toMatchObject({ code: 'backfill', applied: 2, stopped: 'complete' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('counts an event the webhook already handled as a duplicate and changes nothing', async () => {
    stub();
    const { db, logs, use } = setup([event(1)]);
    await runBackfill(use);
    db.docs.delete('stripeBackfillState/position'); // a full pass lists it again
    await runBackfill(use);
    expect(logs.at(-1)).toMatchObject({ code: 'backfill', listed: 1, applied: 0, duplicates: 1 });
  });

  it('counts an event it cannot handle as failed', async () => {
    stub();
    const { logs, use } = setup([event(1)]);
    const failing = {
      ...use,
      clients: {
        ...use.clients,
        payments: () => ({
          paymentIntents: { retrieve: () => Promise.reject(new Error('down')) },
        }),
      },
    } as unknown as typeof use;
    await runBackfill(failing);
    expect(logs.at(-1)).toMatchObject({ code: 'backfill', listed: 1, applied: 0, failed: 1 });
  });

  it.each([
    ['STRIPE_API_KEY', undefined],
    ['STRIPE_WEBHOOK_SECRET', 'MARKER9f2c'],
    ['ERASED_MARK_KEY', 'MARKER9f2c'],
  ])('logs the name of a wrong %s, never its value, and lists nothing', async (name, value) => {
    stub({ [name]: value });
    const { logs, asked, database, use } = setup([event(1)]);
    await runBackfill(use);
    expect(logs).toEqual([{ code: 'misconfigured', setting: name }]);
    expect(asked).toEqual([]);
    expect(database).not.toHaveBeenCalled();
    expect(JSON.stringify(logs)).not.toContain('MARKER');
  });

  it('does not call an unexpected failure a wrong setting', async () => {
    vi.resetModules();
    vi.doMock('../../src/kit/params.js', () => ({
      readWebhookSettings: () => {
        throw new RangeError('unexpected');
      },
    }));
    const { runBackfill: run } = await import('../../src/kit/backfill.js');
    const { logs, database, use } = setup([event(1)]);
    await expect(run(use)).rejects.toThrow(RangeError);
    expect(logs).toEqual([]);
    expect(database).not.toHaveBeenCalled();
    vi.doUnmock('../../src/kit/params.js');
  });
});
