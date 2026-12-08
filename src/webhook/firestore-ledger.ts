import type { FirestoreDatabase, FirestoreEventStoreOptions } from './firestore-store.js';
import type {
  EventLedger,
  LedgerOutcome,
  QueuedLedgerRecord,
  QueuedRecordFinder,
} from './ledger.js';

/** The query the ledger runs to list queued records: one equality filter and a limit, which Firestore serves from its automatic single-field index. */
interface QueuedQuery {
  where(
    field: string,
    op: '==',
    value: string,
  ): {
    limit(count: number): {
      get(): Promise<{
        readonly docs: readonly { readonly id: string; data(): Record<string, unknown> }[];
      }>;
    };
  };
}

/** The most queued records one listing reads. Records younger than the cut-off are read too and left out, so this is larger than one replay run. */
export const QUEUED_SCAN_LIMIT = 1000;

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
 * `findQueued` queries the records whose outcome is `queued` (at most `QUEUED_SCAN_LIMIT` of them) and keeps those received before the time.
 */
export function createFirestoreEventLedger(
  db: FirestoreDatabase,
  options: FirestoreEventStoreOptions = {},
): EventLedger & QueuedRecordFinder {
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
      const page = await query.where('outcome', '==', 'queued').limit(QUEUED_SCAN_LIMIT).get();
      const found: QueuedLedgerRecord[] = [];
      for (const doc of page.docs) {
        const data = doc.data();
        const receivedAt = data['receivedAt'];
        const type = data['type'];
        if (typeof receivedAt !== 'string' || typeof type !== 'string' || !(receivedAt < before))
          continue;
        found.push({ id: doc.id, type, receivedAt });
      }
      found.sort((a, b) => a.receivedAt.localeCompare(b.receivedAt) || a.id.localeCompare(b.id));
      return found.slice(0, limit);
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
