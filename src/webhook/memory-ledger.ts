import type {
  EventLedger,
  LedgerOutcome,
  LedgerRecord,
  QueuedLedgerRecord,
  QueuedRecordFinder,
  ReplayFailureRecorder,
} from './ledger.js';
import { REPLAY_FAILURE_LIMIT, plainLastError } from './ledger.js';

/** An in-memory ledger for tests and local runs. */
type MemoryRecord = LedgerRecord & {
  outcome: LedgerOutcome;
  skipCode?: string;
  replayFailures?: number;
  replayLastError?: string;
};

export interface MemoryEventLedger extends EventLedger, QueuedRecordFinder, ReplayFailureRecorder {
  get(id: string): Readonly<MemoryRecord> | undefined;
  size(): number;
}

export function createMemoryEventLedger(): MemoryEventLedger {
  const records = new Map<string, MemoryRecord>();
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
    findQueued(before, limit) {
      const found: QueuedLedgerRecord[] = [...records.values()]
        .filter(
          (r) =>
            r.outcome === 'queued' &&
            r.receivedAt < before &&
            (r.replayFailures ?? 0) < REPLAY_FAILURE_LIMIT,
        )
        .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt) || a.id.localeCompare(b.id))
        .slice(0, Math.max(0, limit))
        .map((r) => ({ id: r.id, type: r.type, receivedAt: r.receivedAt }));
      return Promise.resolve(found);
    },
    recordReplayFailure(id, lastError) {
      const existing = records.get(id);
      if (existing === undefined) return Promise.resolve({ status: 'unknown' } as const);
      if (existing.outcome !== 'queued')
        return Promise.resolve({ status: 'already_done' } as const);
      existing.replayFailures = (existing.replayFailures ?? 0) + 1;
      existing.replayLastError = plainLastError(lastError);
      return Promise.resolve({ status: 'recorded', failures: existing.replayFailures } as const);
    },
    get: (id) => records.get(id),
    size: () => records.size,
  };
}
