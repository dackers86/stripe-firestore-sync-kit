import type { EventRecord, EventStore } from './store.js';

/** An in-memory event store with the same exactly-once behaviour as the real one. For tests and the emulator-free unit suite. */
export interface MemoryEventStore extends EventStore {
  get(id: string): EventRecord | undefined;
  size(): number;
}

export function createMemoryEventStore(): MemoryEventStore {
  const records = new Map<string, EventRecord>();
  const inFlight = new Set<string>();
  return {
    async runOnce(record, work) {
      if (records.has(record.id) || inFlight.has(record.id)) return false;
      inFlight.add(record.id);
      try {
        await work();
        records.set(record.id, record);
        return true;
      } finally {
        inFlight.delete(record.id);
      }
    },
    get: (id) => records.get(id),
    size: () => records.size,
  };
}
