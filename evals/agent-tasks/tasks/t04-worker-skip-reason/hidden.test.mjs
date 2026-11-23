// Hidden test: copied into the working copy as test/hidden-<id>.test.mjs only when the run is graded, so an agent never sees it.
import { describe, expect, it } from 'vitest';
import { createEventWorker, createMemoryEventLedger } from '../src/index.ts';

const job = (type) => ({
  event: { id: 'evt_test_hidden1', type, livemode: false, data: { object: { id: 'sub_test_1' } } },
  receivedMs: Date.parse('2026-11-20T12:00:00Z'),
});

describe('the answer of the event worker', () => {
  it('carries the reason of a skipped job', async () => {
    const worker = createEventWorker({
      ledger: createMemoryEventLedger(),
      handlers: {
        'customer.subscription.updated': () => Promise.resolve({ skipped: 'no_user_id' }),
      },
    });
    expect(await worker(job('customer.subscription.updated'))).toEqual({
      status: 'done',
      outcome: 'skipped',
      reason: 'no_user_id',
    });
  });
  it('has no reason for a job that was applied', async () => {
    const worker = createEventWorker({
      ledger: createMemoryEventLedger(),
      handlers: { 'customer.subscription.updated': () => Promise.resolve(undefined) },
    });
    expect(await worker(job('customer.subscription.updated'))).toEqual({
      status: 'done',
      outcome: 'applied',
    });
  });
});
