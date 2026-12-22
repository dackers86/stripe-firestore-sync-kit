import type { EventRecord, EventStore } from './store.js';

/*
 * The smallest part of a Firestore database that the event store uses. A `Firestore` instance from `firebase-admin` has this shape,
 * so the package never imports `firebase-admin` itself: the caller passes in a database it already created.
 */
export interface FirestoreDocumentRef {
  readonly id: string;
}
export interface FirestoreSnapshot {
  readonly exists: boolean;
  /** The stored fields, or undefined when the document does not exist. */
  data(): Record<string, unknown> | undefined;
}
export interface FirestoreTransaction {
  get(ref: FirestoreDocumentRef): Promise<FirestoreSnapshot>;
  create(ref: FirestoreDocumentRef, data: Record<string, unknown>): unknown;
  /** Writes the whole document, replacing what is there. */
  set(ref: FirestoreDocumentRef, data: Record<string, unknown>): unknown;
}
export interface FirestoreDatabase {
  collection(path: string): { doc(id: string): FirestoreDocumentRef };
  runTransaction<T>(update: (transaction: FirestoreTransaction) => Promise<T>): Promise<T>;
}

export interface FirestoreEventStoreOptions {
  /** The collection that holds one document per event. Default `stripeEvents`. */
  readonly collection?: string;
}

const COLLECTION = /^[A-Za-z][A-Za-z0-9_-]{0,99}$/;
const SKIP_CODE = /^[a-z_]{1,40}$/;
const ALREADY_EXISTS = new Set<unknown>([6, 'already-exists', 'ALREADY_EXISTS']);

/** Thrown out of the transaction function when the work failed. It has no `code`, so the Firestore client does not run the function again. */
class WorkFailed extends Error {
  constructor() {
    super('the work failed');
  }
}

function isAlreadyExists(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    ALREADY_EXISTS.has((error as { code?: unknown }).code)
  );
}

/**
 * An event store on Firestore. `runOnce` runs one transaction: it reads the event document, stops when it exists, otherwise
 * runs the work and then creates the document, so the record is written only after the work succeeded. If the work or the store
 * fails, nothing is recorded and the error reaches the caller, who answers 500 so Stripe delivers the event again.
 *
 * The record holds the event id (the document id), the type, the time received, the outcome, the short skip code of a skipped event when its handler gave one, and `expiresAt` as a date, which a
 * Firestore time-to-live policy on that field can use. It never holds the event body.
 *
 * Firestore may run the transaction function more than once when two writers collide, so the work must be safe to repeat
 * (writing the current state of an object is). An error the work throws never causes that rerun: the client reruns a function
 * whose error carries one of its retryable codes (for example 14, unavailable), so the store ends the transaction with an error
 * that has no code and then rejects with the original error. A second delivery that collides ends in the document existing, and answers false.
 */
export function createFirestoreEventStore(
  db: FirestoreDatabase,
  options: FirestoreEventStoreOptions = {},
): EventStore {
  if (typeof (db as Partial<FirestoreDatabase> | undefined)?.runTransaction !== 'function') {
    throw new TypeError('db must be a Firestore database');
  }
  const collection = options.collection ?? 'stripeEvents';
  if (!COLLECTION.test(collection))
    throw new TypeError('collection is not a valid collection name');
  return {
    async runOnce(record: EventRecord, work: () => Promise<void>): Promise<boolean> {
      const ref = db.collection(collection).doc(record.id);
      let failure: { readonly error: unknown } | undefined;
      try {
        return await db.runTransaction(async (transaction) => {
          if ((await transaction.get(ref)).exists) return false;
          try {
            await work();
          } catch (error) {
            failure = { error };
            throw new WorkFailed();
          }
          transaction.create(ref, {
            type: record.type,
            receivedAt: record.receivedAt,
            expiresAt: new Date(record.expiresAt),
            outcome: record.outcome,
            ...(record.outcome === 'skipped' &&
            record.skipCode !== undefined &&
            SKIP_CODE.test(record.skipCode)
              ? { skipCode: record.skipCode }
              : {}),
          });
          return true;
        });
      } catch (error) {
        if (failure !== undefined) throw failure.error; // the work's own error, once, whatever its code
        if (isAlreadyExists(error)) return false; // another delivery created the record first
        throw error;
      }
    },
  };
}
