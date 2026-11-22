import type { UnlinkedStore, UnlinkedSubscription } from './unlinked-types.js';

/** An in-memory store of unlinked subscriptions, for tests and local use. */
export function createMemoryUnlinkedStore(): UnlinkedStore {
  const records = new Map<string, UnlinkedSubscription>();
  const read = (all: UnlinkedSubscription[], limit: number) => ({
    records: all.slice(0, limit),
    truncated: all.length > limit,
  });
  return {
    put(record) {
      const existing = records.get(record.id);
      if (existing !== undefined && existing.observedAtMs > record.observedAtMs) {
        return Promise.resolve('skipped_older');
      }
      records.set(record.id, { ...record, priceIds: [...record.priceIds] });
      return Promise.resolve('written');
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
