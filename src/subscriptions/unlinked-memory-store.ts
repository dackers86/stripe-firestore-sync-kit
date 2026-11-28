import { randomUUID } from 'node:crypto';
import { decideWrite, NO_RECORD, revisionOf } from './order.js';
import type { UnlinkedStore, UnlinkedSubscription } from './unlinked-types.js';

/** An in-memory store of unlinked subscriptions, for tests and local use. */
export function createMemoryUnlinkedStore(): UnlinkedStore {
  const records = new Map<string, UnlinkedSubscription>();
  const read = (all: UnlinkedSubscription[], limit: number) => ({
    records: all.slice(0, limit),
    truncated: all.length > limit,
  });
  const marks = new Map<string, string>();
  const revision = (id: string): string => {
    const record = records.get(id);
    return record === undefined ? NO_RECORD : revisionOf(marks.get(id), record.observedAtMs);
  };
  return {
    revision: (id) => Promise.resolve(revision(id)),
    put(record, expected) {
      const existing = records.get(record.id);
      const stored = existing && { status: existing.status, revision: revision(record.id) };
      const result = decideWrite(stored, record, expected);
      if (result === 'written') {
        marks.set(record.id, randomUUID());
        records.set(record.id, { ...record, priceIds: [...record.priceIds] });
      }
      return Promise.resolve(result);
    },
    listForCustomer: (customerId, limit) =>
      Promise.resolve(
        read(
          [...records.values()].filter((r) => r.customerId === customerId),
          limit,
        ),
      ),
    list: (limit) => Promise.resolve(read([...records.values()], limit)),
    remove: (id) => Promise.resolve(records.delete(id)),
  };
}
