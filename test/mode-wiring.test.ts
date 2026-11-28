import { describe, expect, it } from 'vitest';
import * as kit from '../src/index.js';
import { FAKE_SECRET, eventBody, header } from './support/sign.js';

type Mode = 'live' | 'test';
const NOW_MS = Date.parse('2026-11-26T12:00:00Z');
const other = (mode: Mode): Mode => (mode === 'live' ? 'test' : 'live');
const TYPE = 'payment_intent.succeeded';

/** Payment handlers over a fake client of one mode, which records what they write. */
function payments(mode: Mode, writes: string[] = []) {
  return kit.createPaymentHandlers({
    erased: false,
    stripe: {
      mode,
      paymentIntents: {
        retrieve: () =>
          Promise.resolve({
            id: 'pi_1',
            livemode: mode === 'live',
            status: 'succeeded',
            amount: 1,
            currency: 'gbp',
            created: 1,
            metadata: { firebaseUid: 'user_1' },
          }),
      },
    } as never,
    payments: {
      revision: () => Promise.resolve('absent'),
      apply: (id: string) => {
        writes.push(id);
        return Promise.resolve('written');
      },
    } as never,
  });
}

const request = (livemode: unknown) => {
  const rawBody = eventBody({
    id: 'evt_1',
    type: TYPE,
    livemode,
    data: { object: { id: 'pi_1' } },
  });
  return {
    method: 'POST',
    headers: { 'stripe-signature': header(FAKE_SECRET, NOW_MS / 1000, rawBody) },
    rawBody,
  };
};

describe.each(['test', 'live'] as const)('a webhook wired with %s handlers', (mode) => {
  const setup = () => {
    const writes: string[] = [];
    const store = kit.createMemoryEventStore();
    const handle = kit.createWebhookHandler({
      endpointSecret: FAKE_SECRET,
      store,
      handlers: payments(mode, writes),
      now: () => NOW_MS,
    });
    return { writes, store, handle };
  };

  it('takes its mode from them and processes an event of that mode', async () => {
    const t = setup();
    const answer = await t.handle(request(mode === 'live'));
    expect(answer.body).toEqual({ received: true, outcome: 'applied' });
    expect(t.writes).toEqual(['pi_1']);
  });

  it('refuses an event of the other mode and records nothing', async () => {
    const t = setup();
    const answer = await t.handle(request(other(mode) === 'live'));
    const code = other(mode) === 'live' ? 'live_event_refused' : 'test_event_refused';
    expect(answer).toEqual({ status: 400, body: { error: code } });
    expect(t.store.get('evt_1')).toBeUndefined();
    expect(t.writes).toEqual([]);
  });

  it('refuses a missing or malformed livemode and records nothing', async () => {
    for (const value of [undefined, null, 'true', 'false', 1]) {
      const t = setup();
      expect((await t.handle(request(value))).body).toEqual({ error: 'invalid_event' });
      expect(t.store.get('evt_1')).toBeUndefined();
    }
  });

  it('cannot be wired with another mode: the webhook, the worker and the processor throw', () => {
    const wired = {
      endpointSecret: FAKE_SECRET,
      store: kit.createMemoryEventStore(),
      handlers: payments(mode),
      mode: other(mode),
    };
    expect(() => kit.createWebhookHandler(wired)).toThrow('mode');
    expect(() => kit.createEventProcessor(wired)).toThrow('mode');
    expect(() =>
      kit.createEventWorker({
        ledger: kit.createMemoryEventLedger(),
        handlers: payments(mode),
        mode: other(mode),
      }),
    ).toThrow('mode');
  });

  it('cannot join handlers of two modes, also through an earlier composition', () => {
    const composed = kit.composeHandlers(payments(mode));
    expect(() => kit.composeHandlers(composed, payments(other(mode)))).toThrow('mode');
    const both = kit.composeHandlers(payments(mode), payments(mode));
    expect(() =>
      kit.createWebhookHandler({
        endpointSecret: FAKE_SECRET,
        store: kit.createMemoryEventStore(),
        handlers: both,
        mode: other(mode),
      }),
    ).toThrow('mode');
    expect(() =>
      kit.createWebhookHandler({
        endpointSecret: FAKE_SECRET,
        store: kit.createMemoryEventStore(),
        handlers: { ...payments(mode), 'x.y': payments(other(mode))[TYPE] as never },
      }),
    ).toThrow('mode');
  });

  it('the processor runs nothing for an event of the other mode', async () => {
    const writes: string[] = [];
    const store = kit.createMemoryEventStore();
    const process = kit.createEventProcessor({
      endpointSecret: FAKE_SECRET,
      store,
      handlers: payments(mode, writes),
    });
    await expect(
      process({
        id: 'evt_1',
        type: TYPE,
        livemode: other(mode) === 'live',
        data: { object: { id: 'pi_1' } },
      }),
    ).rejects.toThrow('mode_mismatch');
    expect(store.get('evt_1')).toBeUndefined();
    expect(writes).toEqual([]);
  });

  it('the worker drops a job of the other mode', async () => {
    const writes: string[] = [];
    const worker = kit.createEventWorker({
      ledger: kit.createMemoryEventLedger(),
      handlers: payments(mode, writes),
    });
    const job = {
      receivedMs: NOW_MS,
      event: { id: 'evt_1', type: TYPE, livemode: other(mode) === 'live', data: {} },
    };
    expect(await worker(job)).toEqual({ status: 'invalid_job' });
    expect(writes).toEqual([]);
  });

  it('the queued endpoint takes the mode it is given', async () => {
    const jobs: unknown[] = [];
    const handle = kit.createQueuedWebhookHandler({
      endpointSecret: FAKE_SECRET,
      ledger: kit.createMemoryEventLedger(),
      queue: { enqueue: (job: unknown) => Promise.resolve(void jobs.push(job)) },
      mode,
      now: () => NOW_MS,
    });
    expect((await handle(request(other(mode) === 'live'))).status).toBe(400);
    expect(jobs).toEqual([]);
    expect((await handle(request(mode === 'live'))).status).toBe(200);
    expect(jobs).toHaveLength(1);
  });

  it('the backfill refuses listed events of the other mode', async () => {
    const processed: string[] = [];
    const listed = [mode === 'live', other(mode) === 'live', undefined].map((livemode, i) => ({
      id: `evt_${String(i)}`,
      type: TYPE,
      livemode,
      created: NOW_MS / 1000,
      data: {},
    }));
    const result = await kit.createBackfill({
      events: { mode, list: () => Promise.resolve({ data: listed, has_more: false }) } as never,
      process: (found) => {
        processed.push(found.id);
        return Promise.resolve({ status: 'duplicate' });
      },
      types: [TYPE],
      now: () => NOW_MS,
    })();
    expect(processed).toEqual(['evt_0']);
    expect(result.refused).toBe(2);
  });
});

describe('the mode of a wiring', () => {
  const base = { endpointSecret: FAKE_SECRET, store: kit.createMemoryEventStore() };

  it('is test for a client or handlers that name none', () => {
    expect(kit.defineWebhookConfig(base).mode).toBe('test');
    expect(kit.defineWebhookConfig({ ...base, handlers: { 'x.y': async () => {} } }).mode).toBe(
      'test',
    );
  });

  it('can be set for handlers of the app that name none', () => {
    const mode = kit.stripeKeyMode(['rk', 'live', 'A1b2C3d4E5f6'].join('_'));
    expect(kit.defineWebhookConfig({ ...base, mode }).mode).toBe('live');
  });

  it('refuses a mode that is neither live nor test', () => {
    expect(() => kit.defineWebhookConfig({ ...base, mode: 'prod' as never })).toThrow('mode');
    expect(() => payments('prod' as never)).toThrow('mode');
  });
});
