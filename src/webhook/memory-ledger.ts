import type { EventLedger, LedgerOutcome, LedgerRecord } from './ledger.js';

/** An in-memory ledger for tests and local runs. */
export interface MemoryEventLedger extends EventLedger {
  get(
    id: string,
  ): (LedgerRecord & { readonly outcome: LedgerOutcome; readonly skipCode?: string }) | undefined;
  size(): number;
}

export function createMemoryEventLedger(): MemoryEventLedger {
  const records = new Map<string, LedgerRecord & { outcome: LedgerOutcome; skipCode?: string }>();
  return {
    reserve(record) {
      const existing = records.get(record.id);
      if (existing !== undefined) {
        return Promise.resolve({ status: 'known', outcome: existing.outcome } as const);
      }
      records.set(record.id, {
        id: record.id,
        type: record.type,
        receivedAt: record.receivedAt,
        expiresAt: record.expiresAt,
        outcome: 'queued',
      });
      return Promise.resolve({ status: 'new' } as const);
    },
    status: (id) => Promise.resolve(records.get(id)?.outcome),
    complete(id, outcome, skipCode) {
      const existing = records.get(id);
      if (existing === undefined) return Promise.resolve('unknown' as const);
      if (existing.outcome !== 'queued') return Promise.resolve('already_done' as const);
      existing.outcome = outcome;
      if (skipCode !== undefined) existing.skipCode = skipCode;
      return Promise.resolve('completed' as const);
    },
    get: (id) => records.get(id),
    size: () => records.size,
  };
}
