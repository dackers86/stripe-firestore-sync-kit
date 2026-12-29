import { describe, expect, it } from 'vitest';
import { createEventProcessor, type LogEntry } from '../src/webhook/handler.js';
import type { EventRecord, EventStore } from '../src/webhook/store.js';
import { FAKE_SECRET } from './support/sign.js';

const event = { id: 'evt_test_1', type: 'customer.updated', livemode: false, data: {} };

/** A store like Firestore's: a transaction may run the work again when the data changed, and the record written is the one after the last run. */
function rerunningStore() {
  const written: EventRecord[] = [];
  const store: EventStore = {
    async runOnce(record, work) {
      await work();
      await work();
      written.push({ ...record });
      return true;
    },
  };
  return { store, written };
}

describe('a transaction that runs the work again', () => {
  it('records the outcome of the last run, not of a first run that skipped', async () => {
    const { store, written } = rerunningStore();
    const logs: LogEntry[] = [];
    let runs = 0;
    const process = createEventProcessor({
      endpointSecret: FAKE_SECRET,
      store,

      log: (entry) => logs.push(entry),
      handlers: {
        'customer.updated': () => {
          runs += 1;
          return Promise.resolve(runs === 1 ? { skipped: 'no_user_id' } : undefined);
        },
      },
    });
    const result = await process(event);
    expect(runs).toBe(2);
    expect(result).toEqual({ status: 'recorded', outcome: 'applied' });
    expect(written[0]).toMatchObject({ outcome: 'applied' });
    expect(written[0]?.skipCode).toBeUndefined();
    expect(logs.at(-1)).toMatchObject({ code: 'applied' });
    expect(logs.at(-1)).not.toHaveProperty('reason');
  });

  it('still records a skip when the last run skips', async () => {
    const { store, written } = rerunningStore();
    const process = createEventProcessor({
      endpointSecret: FAKE_SECRET,
      store,

      handlers: { 'customer.updated': () => Promise.resolve({ skipped: 'no_user_id' }) },
    });
    expect(await process(event)).toEqual({
      status: 'recorded',
      outcome: 'skipped',
      reason: 'no_user_id',
    });
    expect(written[0]).toMatchObject({ outcome: 'skipped', skipCode: 'no_user_id' });
  });
});
