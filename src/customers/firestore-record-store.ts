import { randomUUID } from 'node:crypto';
import { NO_RECORD, decideRevision, revisionOf } from '../revision.js';
import type {
  FirestorePaymentStoreOptions,
  PaymentDatabase,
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
  const impl = {
    async revision(customerId: string) {
      const ref = refOf(customerId);
      return db.runTransaction(
        async (transaction) => storedOf((await transaction.get(ref)).data())?.revision ?? NO_RECORD,
      );
    },
    async applyByRevision(
      customerId: string,
      state: CustomerRecordState,
      expected: string,
      taxIds?: TaxIdsState,
    ) {
      const ref = refOf(customerId);
      return db.runTransaction(async (transaction) => {
        const data = (await transaction.get(ref)).data();
        const stored = storedOf(data);
        if (stored?.final !== true && alreadyHolds(data, state, taxIds)) return 'written' as const; // nothing to change, so no new revision
        const result = decideRevision(stored, false, expected);
        if (result !== 'written') return result === 'final' ? ('stale' as const) : result;
        transaction.set(
          ref,
          { ...state, ...taxIdsFields(taxIds), revision: randomUUID() },
          { merge: true },
        );
        return result;
      });
    },
    async taxIdsByRevision(customerId: string, state: TaxIdsState, expected: string) {
      const ref = refOf(customerId);
      return db.runTransaction(async (transaction) => {
        const data = (await transaction.get(ref)).data();
        if (data === undefined) return 'absent' as const;
        if (data['deleted'] !== true && sameTaxIds(data, state)) return 'written' as const;
        const result = decideRevision(storedOf(data), false, expected);
        if (result !== 'written') return result === 'final' ? ('stale' as const) : result;
        transaction.set(ref, { ...taxIdsFields(state), revision: randomUUID() }, { merge: true });
        return result;
      });
    },
    async legacyApply(customerId: string, state: CustomerRecordState, taxIds?: TaxIdsState) {
      const ref = refOf(customerId);
      return db.runTransaction(async (transaction) => {
        const current = (await transaction.get(ref)).data();
        if (current?.['deleted'] === true) return 'stale';
        const seen = current?.['observedAt'];
        const customerStale = typeof seen === 'number' && seen > state.observedAt;
        const seenTax = current?.['taxIdsObservedAt'];
        const taxStale =
          taxIds === undefined ||
          (typeof seenTax === 'number' && seenTax > taxIds.taxIdsObservedAt);
        if (customerStale && taxStale) return 'stale';
        transaction.set(
          ref,
          {
            ...(customerStale ? {} : { ...state }),
            ...(taxStale ? {} : taxIdsFields(taxIds)),
          },
          { merge: true },
        );
        return 'written';
      });
    },
    async legacyTaxIds(customerId: string, state: TaxIdsState) {
      const ref = refOf(customerId);
      return db.runTransaction(async (transaction) => {
        const current = (await transaction.get(ref)).data();
        if (current === undefined) return 'absent';
        if (current['deleted'] === true) return 'stale';
        const seen = current['taxIdsObservedAt'];
        if (typeof seen === 'number' && seen > state.taxIdsObservedAt) return 'stale';
        transaction.set(ref, taxIdsFields(state), { merge: true });
        return 'written';
      });
    },
    async markDeleted(customerId: string, observedAt: number) {
      const ref = refOf(customerId);
      return db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        const current = snapshot.data();
        if (current === undefined) return 'absent';
        const seen = current['observedAt'];
        if (typeof seen === 'number' && seen > observedAt) return 'stale';
        transaction.set(ref, { deleted: true, taxExempt: null, observedAt }, { merge: true });
        return 'written';
      });
    },
  };
  return {
    revision: (customerId: string) => impl.revision(customerId),
    markDeleted: (customerId: string, observedAt: number) =>
      impl.markDeleted(customerId, observedAt),
    // With the revision read before the fetch, the write is checked against it; without it, the old clock rule still applies until the handlers
    // pass the revision.
    apply: ((
      customerId: string,
      state: CustomerRecordState,
      third?: string | TaxIdsState,
      fourth?: TaxIdsState,
    ) =>
      typeof third === 'string'
        ? impl.applyByRevision(customerId, state, third, fourth)
        : impl.legacyApply(customerId, state, third)) as CustomerRecordStore['apply'],
    applyTaxIds: (customerId: string, state: TaxIdsState, expected?: string) =>
      expected === undefined
        ? impl.legacyTaxIds(customerId, state)
        : impl.taxIdsByRevision(customerId, state, expected),
  };
}
