import { randomUUID } from 'node:crypto';
import { NO_RECORD, decideRevision, revisionOf } from '../revision.js';
import type {
  FirestorePaymentStoreOptions,
  PaymentDatabase,
  PaymentDocumentRef,
} from '../payments/firestore-payment-store.js';
import type { CustomerRecordState, CustomerRecordStore, TaxIdsState } from './types.js';

const taxIdsFields = (state: TaxIdsState | undefined): Record<string, unknown> =>
  state === undefined ? {} : { ...state, taxIds: state.taxIds.map((t) => ({ ...t })) };

/** True when the stored list already says what `state` says: the same ids, types and statuses, and the same truncation. Times are not compared. */
const sameTaxIds = (data: Record<string, unknown>, state: TaxIdsState): boolean =>
  data['firebaseUid'] === state.firebaseUid &&
  data['taxIdsTruncated'] === state.taxIdsTruncated &&
  JSON.stringify(data['taxIds']) ===
    JSON.stringify(state.taxIds.map((t) => ({ id: t.id, type: t.type, status: t.status })));

/** True when the stored record already holds these fields (and this list, when one is given), so a write would change nothing but times. */
const alreadyHolds = (
  data: Record<string, unknown> | undefined,
  state: CustomerRecordState,
  taxIds: TaxIdsState | undefined,
): boolean =>
  data !== undefined &&
  data['deleted'] === false &&
  data['firebaseUid'] === state.firebaseUid &&
  data['taxExempt'] === state.taxExempt &&
  data['created'] === state.created &&
  (taxIds === undefined || sameTaxIds(data, taxIds));

const COLLECTION = /^[A-Za-z][A-Za-z0-9_-]{0,99}$/;
const CUSTOMER_ID = /^cus_[A-Za-z0-9_]{1,200}$/;

/**
 * A customer record store on Firestore, one document per Stripe customer in `stripeCustomerRecords` by default. One transaction reads the
 * document and writes the new state only when it still has the revision read before the fetch (`revision`, a random mark that every write changes,
 * for the customer fields and the tax ID list together), so no clock is compared; a document written by an earlier version, with no mark, has the
 * revision of its fetch times. A deleted customer is never brought back. Writing is a merge, so fields that other code sets are kept. This is not
 * the user-to-customer mapping, which is closed to clients: a signed-in client may read its own record. The database has the same small shape as
 * the one the payment store uses.
 */
export function createFirestoreCustomerRecordStore(
  db: PaymentDatabase,
  options: FirestorePaymentStoreOptions = {},
): CustomerRecordStore {
  if (typeof (db as Partial<PaymentDatabase> | undefined)?.runTransaction !== 'function') {
    throw new TypeError('db must be a Firestore database');
  }
  const collection = options.collection ?? 'stripeCustomerRecords';
  if (!COLLECTION.test(collection))
    throw new TypeError('collection is not a valid collection name');
  const refOf = (customerId: string) => {
    if (!CUSTOMER_ID.test(customerId)) throw new TypeError('not a customer id');
    return db.collection(collection).doc(customerId);
  };
  /** What the write rule needs of a stored document. */
  const storedOf = (data: Record<string, unknown> | undefined) => {
    if (data === undefined) return undefined;
    const at = data['observedAt'];
    const taxAt = data['taxIdsObservedAt'];
    return {
      final: data['deleted'] === true,
      revision: revisionOf(
        data['revision'],
        Math.max(typeof at === 'number' ? at : 0, typeof taxAt === 'number' ? taxAt : 0),
      ),
    };
  };
  /** A plain read, outside a transaction, when the database has one on its document reference: it takes no lock. */
  const peek = async (
    ref: PaymentDocumentRef,
  ): Promise<{ data(): Record<string, unknown> | undefined } | undefined> =>
    ref.get === undefined ? undefined : ref.get();
  /** What a write of `state` on a record as `data` comes to: `write` when the record is to be written, else the answer. */
  const decideApply = (
    data: Record<string, unknown> | undefined,
    state: CustomerRecordState,
    expected: string,
    taxIds: TaxIdsState | undefined,
  ): 'write' | 'written' | 'stale' | 'conflict' => {
    const stored = storedOf(data);
    if (stored?.final !== true && alreadyHolds(data, state, taxIds)) return 'written'; // nothing to change, so no new revision
    const result = decideRevision(stored, false, expected);
    return result === 'written' ? 'write' : result === 'final' ? 'stale' : result;
  };
  const decideTaxIds = (
    data: Record<string, unknown> | undefined,
    state: TaxIdsState,
    expected: string,
  ): 'write' | 'written' | 'stale' | 'conflict' | 'absent' => {
    if (data === undefined) return 'absent';
    if (data['deleted'] !== true && sameTaxIds(data, state)) return 'written';
    const result = decideRevision(storedOf(data), false, expected);
    return result === 'written' ? 'write' : result === 'final' ? 'stale' : result;
  };
  const decideDeleted = (
    data: Record<string, unknown> | undefined,
  ): 'write' | 'written' | 'absent' => {
    if (data === undefined) return 'absent';
    return data['deleted'] === true && data['taxExempt'] === null ? 'written' : 'write'; // already marked: nothing to change
  };
  return {
    async revision(customerId: string) {
      const ref = refOf(customerId);
      // Only a value read before the fetch is needed; the write checks it inside its transaction. A plain read takes no lock, so many handlers
      // that read it do not wait for each other or for a write.
      const read =
        (await peek(ref)) ?? (await db.runTransaction((transaction) => transaction.get(ref)));
      return storedOf(read.data())?.revision ?? NO_RECORD;
    },
    // The three writes look first with a plain read and open a transaction, which locks the one document, only for a write that is to be made:
    // many events for one customer then do not queue for the lock to find out that there is nothing to do. The transaction decides again.
    async apply(
      customerId: string,
      state: CustomerRecordState,
      expected: string,
      taxIds?: TaxIdsState,
    ) {
      const ref = refOf(customerId);
      const snapshot = await peek(ref);
      if (snapshot !== undefined) {
        const first = decideApply(snapshot.data(), state, expected, taxIds);
        if (first !== 'write') return first;
      }
      return db.runTransaction(async (transaction) => {
        const decided = decideApply((await transaction.get(ref)).data(), state, expected, taxIds);
        if (decided !== 'write') return decided;
        transaction.set(
          ref,
          { ...state, ...taxIdsFields(taxIds), revision: randomUUID() },
          { merge: true },
        );
        return 'written' as const;
      });
    },
    async applyTaxIds(customerId: string, state: TaxIdsState, expected: string) {
      const ref = refOf(customerId);
      const snapshot = await peek(ref);
      if (snapshot !== undefined) {
        const first = decideTaxIds(snapshot.data(), state, expected);
        if (first !== 'write') return first;
      }
      return db.runTransaction(async (transaction) => {
        const decided = decideTaxIds((await transaction.get(ref)).data(), state, expected);
        if (decided !== 'write') return decided;
        transaction.set(ref, { ...taxIdsFields(state), revision: randomUUID() }, { merge: true });
        return 'written' as const;
      });
    },
    async markDeleted(customerId: string, observedAt: number) {
      const ref = refOf(customerId);
      const snapshot = await peek(ref);
      if (snapshot !== undefined) {
        const first = decideDeleted(snapshot.data());
        if (first !== 'write') return first;
      }
      return db.runTransaction(async (transaction) => {
        const decided = decideDeleted((await transaction.get(ref)).data());
        if (decided !== 'write') return decided;
        transaction.set(
          ref,
          { deleted: true, taxExempt: null, observedAt, revision: randomUUID() },
          { merge: true },
        );
        return 'written' as const;
      });
    },
  };
}
