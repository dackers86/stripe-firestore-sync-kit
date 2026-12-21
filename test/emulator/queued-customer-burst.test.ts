// One customer created, updated several times and deleted within moments, through the queued endpoint and the worker, with the jobs run at the
// same time and out of order, on the Firestore emulator. Stripe is a fake. Every record of the queued ledger must leave `queued`.
import { describe, expect, it } from 'vitest';
import { createFirestoreCustomerRecordStore } from '../../src/customers/firestore-record-store.js';
import { createCustomerRecordHandlers } from '../../src/customers/handlers.js';
import type { CustomerRecordObject } from '../../src/customers/types.js';
import { createFirestoreEntitlementStore } from '../../src/entitlements/firestore-entitlement-store.js';
import { createEntitlementHandlers } from '../../src/entitlements/handlers.js';
import { composeHandlers } from '../../src/webhook/compose.js';
import { createFirestoreEventLedger } from '../../src/webhook/firestore-ledger.js';
import { createFirestoreEventStore } from '../../src/webhook/firestore-store.js';
import {
  createWebhookHandler,
  type LogEntry,
  type WebhookRequest,
} from '../../src/webhook/handler.js';
import { createMemoryEventQueue, type QueuedEvent } from '../../src/webhook/queue.js';
import { createQueuedWebhookHandler } from '../../src/webhook/queued.js';
import { createEventWorker } from '../../src/webhook/worker.js';
import { FAKE_SECRET, eventBody, header } from '../support/sign.js';
import { failedRuns } from '../support/unexpected-failures.js';
import { emulatorDb, uniqueCollection } from './support.js';

const CUSTOMER = 'cus_burst1';
const UPDATES = 20;
/** The attempts a queue makes for one job by default. */
const ATTEMPTS = 3;
/**
 * The jobs run at once where many jobs write the same record of a live customer: the customer is never deleted, or only midway. With all of them
 * at once the emulator's transactions on that one document sometimes wait out its lock deadline, again and again, past the time limit of the test.
 */
const LIVE_WIDTH = 4;
const TYPES = [
  'customer.created',
  ...Array<string>(UPDATES).fill('customer.updated'),
  'customer.deleted',
];

/** A repeatable shuffle. */
function shuffled<T>(items: readonly T[], seed: number): T[] {
  let state = seed;
  return items
    .map((item) => {
      state = (state * 1103515245 + 12345) % 2147483648;
      return { item, at: state };
    })
    .sort((a, b) => a.at - b.at)
    .map((x) => x.item);
}

/**
 * When Stripe deletes the customer: from the n-th read of it on; before the first tax ID list is answered; just after that list was answered, whose
 * job then writes only when every other job has finished; or never.
 */
type Deletion =
  | { readonly beforeRead: number }
  | 'before the first list'
  | 'after the first list, which writes last'
  | 'never';

function world(deletion: Deletion) {
  const db = emulatorDb();
  const events = uniqueCollection('events');
  const records = uniqueCollection('records');
  const state = { deleted: false, reads: 0, live: 0, gone: 0 };
  const pause = (n: number) => new Promise((done) => setTimeout(done, (n * 7) % 13));
  const read = async (): Promise<CustomerRecordObject> => {
    state.reads += 1;
    const n = state.reads;
    if (typeof deletion === 'object' && n >= deletion.beforeRead) state.deleted = true;
    const deleted = state.deleted; // what Stripe says when the call is made; the answer arrives later
    await pause(n);
    if (deleted) state.gone += 1;
    else state.live += 1;
    return deleted
      ? { id: CUSTOMER, deleted: true }
      : {
          id: CUSTOMER,
          livemode: false,
          created: 1,
          metadata: { firebaseUid: 'user_burst1' },
          tax_exempt: 'none',
        };
  };
  let release: () => void = () => undefined;
  const othersDone = new Promise<void>((done) => (release = done));
  let held = false;
  const handlers = composeHandlers(
    createCustomerRecordHandlers({
      erased: false,
      stripe: {
        customers: { retrieve: read },
        taxIds: {
          list: async () => {
            if (deletion === 'before the first list') state.deleted = true;
            if (deletion === 'after the first list, which writes last' && !held && !state.deleted) {
              held = true;
              state.deleted = true;
              await othersDone; // the answer was made while the customer existed
              return { data: [], hasMore: false };
            }
            await pause(state.reads);
            if (state.deleted) {
              throw Object.assign(new Error('No such customer'), {
                code: 'resource_missing',
                statusCode: 404,
              });
            }
            return { data: [], hasMore: false };
          },
        },
      },
      customers: createFirestoreCustomerRecordStore(db, { collection: records }),
    }),
    createEntitlementHandlers({
      erased: false,
      stripe: {
        customers: {
          retrieve: async () => {
            const found = await read();
            return {
              id: found.id,
              livemode: false,
              ...(found.deleted === true ? { deleted: true } : {}),
              metadata: found.metadata ?? null,
            };
          },
        },
        entitlements: { listActive: () => Promise.resolve({ lookupKeys: [], truncated: false }) },
      },
      entitlements: createFirestoreEntitlementStore(db, {
        collection: uniqueCollection('entitlements'),
      }),
    }),
  );
  const ledger = createFirestoreEventLedger(db, { collection: events });
  const queue = createMemoryEventQueue();
  const logs: LogEntry[] = [];
  const queued = createQueuedWebhookHandler({ endpointSecret: FAKE_SECRET, ledger, queue });
  const worker = createEventWorker({ ledger, handlers, log: (e) => logs.push(e) });
  /** The plain endpoint, for the same events into the same documents, with a ledger of its own. */
  const plain = createWebhookHandler({
    endpointSecret: FAKE_SECRET,
    store: createFirestoreEventStore(db, { collection: uniqueCollection('plain') }),
    handlers,
  });

  const request = (type: string, i: number): WebhookRequest => {
    const body = eventBody({
      id: `evt_burst_${String(i)}`,
      type,
      data: { object: { id: CUSTOMER, object: 'customer' } },
    });
    const now = Math.floor(Date.now() / 1000);
    return {
      method: 'POST',
      headers: { 'stripe-signature': header(FAKE_SECRET, now, body) },
      rawBody: body,
    };
  };
  /** Runs a job as a queue does: again while it fails, up to the number of attempts. */
  const attempt = async (job: QueuedEvent): Promise<boolean> => {
    for (let i = 0; i < ATTEMPTS; i += 1) {
      try {
        await worker(job);
        return true;
      } catch {
        /* the queue tries again */
      }
    }
    return false;
  };
  const outcomes = async () =>
    (await db.collection(events).get()).docs.map((d) => d.get('outcome') as string);
  const record = async () => (await db.collection(records).doc(CUSTOMER).get()).data();
  return { state, queue, logs, queued, plain, request, attempt, outcomes, record, release };
}

/** Runs `run` for every item, in the order given, with at most `width` at once. -> the results and the most that ran at once */
async function atOnce<T, R>(items: readonly T[], width: number, run: (item: T) => Promise<R>) {
  const results: R[] = [];
  let next = 0;
  let running = 0;
  let peak = 0;
  const lane = async () => {
    for (let item = items[next++]; item !== undefined; item = items[next++]) {
      running += 1;
      peak = Math.max(peak, running);
      results.push(await run(item));
      running -= 1;
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, lane));
  return { results, peak };
}

/** Delivers every event, each twice, in a mixed order, then runs every job on the queue, at once up to `width`, in another order. */
async function burst(
  deletion: Deletion,
  seed: number,
  { alsoPlain = false, width = TYPES.length } = {},
) {
  const w = world(deletion);
  const deliveries = shuffled(
    TYPES.flatMap((type, i) => [w.request(type, i), w.request(type, i)]),
    seed,
  );
  const answers = await Promise.all(deliveries.map(w.queued));
  expect(answers.map((a) => a.status)).toEqual(deliveries.map(() => 200));
  const jobs = shuffled(w.queue.jobs, seed + 1);
  expect(new Set(jobs.map((j) => j.event.id)).size).toBe(TYPES.length);
  let finished = 0;
  const [done] = await Promise.all([
    atOnce(jobs, width, async (job) => {
      const ok = await w.attempt(job);
      finished += 1;
      if (finished === jobs.length - 1) w.release();
      return ok;
    }),
    alsoPlain
      ? Promise.all(
          shuffled(
            TYPES.map((t, i) => w.request(t, i)),
            seed + 2,
          ).map(w.plain),
        )
      : Promise.resolve([]),
  ]);
  expect(done.peak).toBe(Math.min(width, jobs.length));
  expect(done.results).toHaveLength(jobs.length);
  expect(done.results.filter((ok) => !ok)).toEqual([]);
  // no run of a job failed, other than by an aborted transaction under load: a deleted customer is not a reason for the queue to try again
  const runs = failedRuns(w.logs);
  if (runs.aborted > 0) {
    console.log(`burst: ${String(runs.aborted)} run(s) aborted by Firestore and tried again`);
  }
  expect(runs.other).toEqual([]);
  const outcomes = await w.outcomes();
  expect(outcomes).toHaveLength(TYPES.length);
  expect(outcomes.filter((o) => o === 'queued')).toEqual([]);
  return w;
}

describe('a customer created, updated and deleted within moments, through the queued flow', () => {
  const all = TYPES.length;
  it.each([
    ['before any job runs', { beforeRead: 1 }, all],
    ['while the first jobs run', { beforeRead: 3 }, all],
    ['midway', { beforeRead: 15 }, LIVE_WIDTH],
    ['between the read of the customer and the tax ID list', 'before the first list', all],
  ] as const)(
    'leaves no record queued when the customer is deleted %s',
    async (_when, deletion, width) => {
      for (const seed of [1, 2, 3]) {
        const w = await burst(deletion, seed, { width });
        expect(w.state.gone).toBeGreaterThan(0);
        // whatever was written, no record stays that of a live customer
        const record = await w.record();
        if (record !== undefined) expect(record).toMatchObject({ deleted: true });
      }
    },
    60_000,
  );

  it('does not leave a live record when the deletion is handled before an earlier update has written', async () => {
    for (const seed of [7, 8, 9]) {
      const w = await burst('after the first list, which writes last', seed);
      expect(await w.record()).toMatchObject({ deleted: true, firebaseUid: 'user_burst1' });
    }
  }, 60_000);

  it('applies them all while the customer exists, and marks the record when the deletion follows', async () => {
    const w = await burst('never', 4, { width: LIVE_WIDTH });
    expect(await w.record()).toMatchObject({ deleted: false, firebaseUid: 'user_burst1' });
    w.state.deleted = true;
    await w.queued(w.request('customer.deleted', 99));
    const [last] = w.queue.jobs.slice(-1);
    if (last === undefined) throw new Error('no job');
    expect(await w.attempt(last)).toBe(true);
    expect((await w.outcomes()).filter((o) => o === 'queued')).toEqual([]);
    expect(await w.record()).toMatchObject({ deleted: true });
  }, 60_000);

  it('does so while the plain endpoint writes the same documents', async () => {
    for (const seed of [5, 6]) {
      const w = await burst({ beforeRead: 10 }, seed, { alsoPlain: true });
      const record = await w.record();
      if (record !== undefined) expect(record).toMatchObject({ deleted: true });
    }
  }, 60_000);
});
