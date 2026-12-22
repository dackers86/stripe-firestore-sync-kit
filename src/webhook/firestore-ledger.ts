import type { FirestoreDatabase, FirestoreEventStoreOptions } from './firestore-store.js';
import type {
  EventLedger,
  LedgerOutcome,
  QueuedLedgerRecord,
  QueuedRecordFinder,
  ReplayAttemptRecorder,
  ReplayFailureRecorder,
} from './ledger.js';
import { REPLAY_ATTEMPT_LIMIT, REPLAY_FAILURE_LIMIT, plainLastError } from './ledger.js';

/** A queued document as a listing reads it. */
interface QueuedDoc {
  readonly id: string;
  data(): Record<string, unknown>;
}

/**
 * The query the ledger runs to list queued records: one equality filter, a limit and a start after the last document of the page before. With no
 * other ordering Firestore answers in document id order, so this needs only its automatic single-field index.
 */
interface QueuedQuery {
  where(
    field: string,
    op: '==',
    value: string,
  ): {
    startAfter(cursor: QueuedDoc): ReturnType<QueuedQuery['where']>;
    limit(count: number): { get(): Promise<{ readonly docs: readonly QueuedDoc[] }> };
  };
}

/** The most queued records one page of a listing reads. A listing reads page after page, so every queued record is seen. */
export const QUEUED_SCAN_LIMIT = 1000;

/** The failed replays a document counts: a whole number, and none for a document that has no such field. */
function failuresOf(data: Record<string, unknown> | undefined): number {
  const failures = data?.['replayFailures'];
  return typeof failures === 'number' && Number.isInteger(failures) && failures > 0 ? failures : 0;
}

/** The replays queued for a document: a whole number, and none for a document that has no such field. */
function attemptsOf(data: Record<string, unknown> | undefined): number {
  const attempts = data?.['replayAttempts'];
  return typeof attempts === 'number' && Number.isInteger(attempts) && attempts > 0 ? attempts : 0;
}

const oldestFirst = (a: QueuedLedgerRecord, b: QueuedLedgerRecord): number =>
  a.receivedAt.localeCompare(b.receivedAt) || a.id.localeCompare(b.id);

const COLLECTION = /^[A-Za-z][A-Za-z0-9_-]{0,99}$/;
const SKIP_CODE = /^[a-z_]{1,40}$/;
const OUTCOMES = new Set<unknown>(['queued', 'applied', 'skipped']);

function outcomeOf(data: Record<string, unknown> | undefined): LedgerOutcome | undefined {
  const outcome = data?.['outcome'];
  return OUTCOMES.has(outcome) ? (outcome as LedgerOutcome) : undefined;
}

/**
 * An event ledger on Firestore, one document per event id in `stripeEvents` by default (the same collection and fields as the inline event store, so
 * the time-to-live policy on `expiresAt` covers it). `reserve` creates the document as `queued` in one transaction that reads it first; `complete` reads
 * it and moves it from `queued` to its final outcome. Neither runs handler work inside a transaction. The document never holds the event body.
 * `findQueued` queries the records whose outcome is `queued`, `QUEUED_SCAN_LIMIT` at a time in document id order, until it has read them all, and
 * answers the oldest of those received before the time, leaving out a record that has failed `REPLAY_FAILURE_LIMIT` replays. `recordReplayFailure`
 * counts a failed replay on a queued record (`replayFailures`, and `replayLastError` as a plain error class or code). `recordReplayAttempt` counts a replay put on the
 * queue (`replayAttempts`); `findQueued` leaves out a record that has more than `REPLAY_ATTEMPT_LIMIT` of them. These fields are optional, and a record without them has none.
 */
export function createFirestoreEventLedger(
  db: FirestoreDatabase,
  options: FirestoreEventStoreOptions = {},
): EventLedger & QueuedRecordFinder & ReplayFailureRecorder & ReplayAttemptRecorder {
  if (typeof (db as Partial<FirestoreDatabase> | undefined)?.runTransaction !== 'function') {
    throw new TypeError('db must be a Firestore database');
  }
  const collection = options.collection ?? 'stripeEvents';
  if (!COLLECTION.test(collection))
    throw new TypeError('collection is not a valid collection name');
  const refOf = (id: string) => db.collection(collection).doc(id);
  return {
    reserve(record) {
      const ref = refOf(record.id);
      return db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        if (snapshot.exists) {
          return { status: 'known', outcome: outcomeOf(snapshot.data()) ?? 'applied' } as const;
        }
        transaction.create(ref, {
          type: record.type,
          receivedAt: record.receivedAt,
          expiresAt: new Date(record.expiresAt),
          outcome: 'queued',
        });
        return { status: 'new' } as const;
      });
    },
    async status(id) {
      return db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(refOf(id));
        return snapshot.exists ? (outcomeOf(snapshot.data()) ?? 'applied') : undefined;
      });
    },
    async findQueued(before, limit) {
      if (limit < 1) return [];
      const query = db.collection(collection) as unknown as Partial<QueuedQuery>;
      if (typeof query.where !== 'function') throw new TypeError('db cannot query a collection');
      const found: QueuedLedgerRecord[] = [];
      let last: QueuedDoc | undefined;
      for (;;) {
        const filtered = query.where('outcome', '==', 'queued');
        const page = await (last === undefined ? filtered : filtered.startAfter(last))
          .limit(QUEUED_SCAN_LIMIT)
          .get();
        for (const doc of page.docs) {
          const data = doc.data();
          const receivedAt = data['receivedAt'];
          const type = data['type'];
          if (typeof receivedAt !== 'string' || typeof type !== 'string' || !(receivedAt < before))
            continue;
          if (failuresOf(data) >= REPLAY_FAILURE_LIMIT) continue;
          const attempts = attemptsOf(data);
          if (attempts > REPLAY_ATTEMPT_LIMIT) continue;
          found.push({
            id: doc.id,
            type,
            receivedAt,
            ...(attempts === 0 ? {} : { replayAttempts: attempts }),
          });
        }
        // Only the oldest `limit` can be answered, so the list never holds more than a page beyond them.
        if (found.length > limit + QUEUED_SCAN_LIMIT) {
          found.sort(oldestFirst);
          found.length = limit;
        }
        if (page.docs.length < QUEUED_SCAN_LIMIT) break;
        last = page.docs[page.docs.length - 1];
      }
      found.sort(oldestFirst);
      return found.slice(0, limit);
    },
    recordReplayFailure(id, lastError) {
      const ref = refOf(id);
      return db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        const data = snapshot.data();
        if (!snapshot.exists || data === undefined) return { status: 'unknown' } as const;
        if (outcomeOf(data) !== 'queued') return { status: 'already_done' } as const;
        const failures = failuresOf(data) + 1;
        transaction.set(ref, {
          ...data,
          replayFailures: failures,
          replayLastError: plainLastError(lastError),
        });
        return { status: 'recorded', failures } as const;
      });
    },
    recordReplayAttempt(id) {
      const ref = refOf(id);
      return db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        const data = snapshot.data();
        if (!snapshot.exists || data === undefined) return { status: 'unknown' } as const;
        if (outcomeOf(data) !== 'queued') return { status: 'already_done' } as const;
        const attempts = attemptsOf(data) + 1;
        transaction.set(ref, { ...data, replayAttempts: attempts });
        return { status: 'recorded', attempts } as const;
      });
    },
    complete(id, outcome, skipCode) {
      const ref = refOf(id);
      return db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        const data = snapshot.data();
        if (!snapshot.exists || data === undefined) return 'unknown' as const;
        if (outcomeOf(data) !== 'queued') return 'already_done' as const;
        transaction.set(ref, {
          ...data,
          outcome,
          ...(skipCode !== undefined && SKIP_CODE.test(skipCode) ? { skipCode } : {}),
        });
        return 'completed' as const;
      });
    },
  };
}
