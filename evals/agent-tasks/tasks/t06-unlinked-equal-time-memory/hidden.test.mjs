// Hidden test: copied into the working copy as test/hidden-<id>.test.mjs only when the run is graded, so an agent never sees it.
import { describe, expect, it } from 'vitest';
import { createMemoryUnlinkedStore } from '../src/subscriptions/unlinked-memory-store.ts';

const record = (status, observedAtMs) => ({
  id: 'sub_test_1',
  customerId: 'cus_test_1',
  status,
  priceIds: ['price_test_1'],
  observedAtMs,
});

describe('the in-memory store of unlinked subscriptions', () => {
  it('replaces the stored record with one of the same observed time, and skips an older one', async () => {
    const store = createMemoryUnlinkedStore();
    expect(await store.put(record('active', 100))).toBe('written');
    expect(await store.put(record('past_due', 100))).toBe('written');
    expect((await store.listForCustomer('cus_test_1', 5)).records[0]?.status).toBe('past_due');
    expect(await store.put(record('canceled', 99))).toBe('skipped_older');
    expect((await store.listForCustomer('cus_test_1', 5)).records[0]?.status).toBe('past_due');
  });
});
