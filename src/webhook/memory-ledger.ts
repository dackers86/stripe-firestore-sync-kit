import type {
  EventLedger,
  GivenUpRecordStore,
  LedgerOutcome,
  LedgerRecord,
  QueuedLedgerRecord,
  QueuedRecordFinder,
  ReplayAttemptRecorder,
  ReplayWaitRecorder,
  ReplayFailureRecorder,
} from './ledger.js';
import {
  REPLAY_ATTEMPT_LIMIT,
  hasUsedReplays,
  REPLAY_FAILURE_LIMIT,
  isReplayDue,
  plainLastError,
} from './ledger.js';

/** An in-memory ledger for tests and local runs. */
type MemoryRecord = LedgerRecord & {
  outcome: LedgerOutcome;
  skipCode?: string;
  replayFailures?: number;
  replayAttempts?: number;
  replayLastAt?: string;
  replayWaitingAt?: string;
  replayLastError?: string;
};

export interface MemoryEventLedger
  extends
    EventLedger,
    QueuedRecordFinder,
    ReplayFailureRecorder,
    ReplayAttemptRecorder,
    ReplayWaitRecorder,
    GivenUpRecordStore {
  get(id: string): Readonly<MemoryRecord> | undefined;
  size(): number;
}

/** Whether the replay gave a record up: its failures or its replays passed the limit. */
function isGivenUp(r: MemoryRecord): boolean {
  return (r.replayFailures ?? 0) >= REPLAY_FAILURE_LIMIT || hasUsedReplays(r.replayAttempts ?? 0);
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
    findQueued(before, limit, nowMs) {
      const found: QueuedLedgerRecord[] = [...records.values()]
        .filter(
          (r) =>
            r.outcome === 'queued' &&
            r.receivedAt < before &&
            (r.replayFailures ?? 0) < REPLAY_FAILURE_LIMIT &&
            (r.replayAttempts ?? 0) <= REPLAY_ATTEMPT_LIMIT &&
            (nowMs === undefined || isReplayDue(r.replayAttempts ?? 0, r.replayLastAt, nowMs)),
        )
        .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt) || a.id.localeCompare(b.id))
        .slice(0, Math.max(0, limit))
        .map((r) => ({
          id: r.id,
          type: r.type,
          receivedAt: r.receivedAt,
          ...(r.replayAttempts === undefined ? {} : { replayAttempts: r.replayAttempts }),
          ...(r.replayLastAt === undefined ? {} : { replayLastAt: r.replayLastAt }),
          ...(r.replayWaitingAt === undefined ? {} : { replayWaitingAt: r.replayWaitingAt }),
        }));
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
    recordReplayAttempt(id, at) {
      const existing = records.get(id);
      if (existing === undefined) return Promise.resolve({ status: 'unknown' } as const);
      if (existing.outcome !== 'queued')
        return Promise.resolve({ status: 'already_done' } as const);
      existing.replayAttempts = (existing.replayAttempts ?? 0) + 1;
      if (at !== undefined && !Number.isNaN(Date.parse(at))) existing.replayLastAt = at;
      return Promise.resolve({ status: 'recorded', attempts: existing.replayAttempts } as const);
    },
    recordReplayHold(id, at) {
      const existing = records.get(id);
      if (existing === undefined) return Promise.resolve({ status: 'unknown' } as const);
      if (existing.outcome !== 'queued')
        return Promise.resolve({ status: 'already_done' } as const);
      if (!Number.isNaN(Date.parse(at))) existing.replayLastAt = at;
      return Promise.resolve({
        status: 'recorded',
        attempts: existing.replayAttempts ?? 0,
      } as const);
    },
    recordReplayWait(id, at) {
      const existing = records.get(id);
      if (existing === undefined) return Promise.resolve({ status: 'unknown' } as const);
      if (existing.outcome !== 'queued')
        return Promise.resolve({ status: 'already_done' } as const);
      if (!Number.isNaN(Date.parse(at))) existing.replayWaitingAt = at;
      return Promise.resolve({
        status: 'recorded',
        attempts: existing.replayAttempts ?? 0,
      } as const);
    },
    findGivenUp(limit) {
      return Promise.resolve(
        [...records.values()]
          .filter((r) => r.outcome === 'queued' && isGivenUp(r))
          .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt) || a.id.localeCompare(b.id))
          .slice(0, Math.max(0, limit))
          .map((r) => ({
            id: r.id,
            type: r.type,
            receivedAt: r.receivedAt,
            replayFailures: r.replayFailures ?? 0,
            replayAttempts: r.replayAttempts ?? 0,
            ...(r.replayLastError === undefined ? {} : { replayLastError: r.replayLastError }),
          })),
      );
    },
    requeueGivenUp(id) {
      const existing = records.get(id);
      if (existing === undefined) return Promise.resolve('unknown' as const);
      if (existing.outcome !== 'queued' || !isGivenUp(existing))
        return Promise.resolve('not_given_up' as const);
      delete existing.replayFailures;
      delete existing.replayAttempts;
      delete existing.replayLastAt;
      delete existing.replayWaitingAt;
      delete existing.replayLastError;
      return Promise.resolve('requeued' as const);
    },
    get: (id) => records.get(id),
    size: () => records.size,
  };
}
