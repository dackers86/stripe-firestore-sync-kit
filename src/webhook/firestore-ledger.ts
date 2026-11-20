import type { FirestoreDatabase, FirestoreEventStoreOptions } from './firestore-store.js';
import type { EventLedger, LedgerOutcome } from './ledger.js';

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
 */
export function createFirestoreEventLedger(
  db: FirestoreDatabase,
  options: FirestoreEventStoreOptions = {},
): EventLedger {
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
