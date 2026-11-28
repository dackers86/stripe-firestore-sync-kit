import { randomUUID } from 'node:crypto';
import { NO_RECORD, revisionOf } from '../revision.js';
import type { FirestorePaymentStoreOptions, PaymentDatabase } from './firestore-payment-store.js';
import type { FlagRevisions, PaymentFlagStore } from './types.js';

const COLLECTION = /^[A-Za-z][A-Za-z0-9_-]{0,99}$/;
const PAYMENT_ID = /^[A-Za-z0-9_]{1,200}$/;

/**
 * Flags on the payment documents that `createFirestorePaymentStore` writes (same collection, `stripePayments` by default).
 * One transaction reads the document, raises the flags and writes only those fields, so the payment's own fields are left as they are.
 * A dispute flag never goes back down. The refund fields follow the latest state: a flag set with `refundObservedAt` replaces them, down as well as up (a refund can fail). Without `refundObservedAt` they only go up.
 * The dispute status can change too. Both are written only when their group still has the revision read before the fetch, so events that arrive
 * late or twice cannot undo a newer state. Each such write sets a new `refundRevision` or `disputeRevision`.
 * A payment that has no document yet is reported as `missing`; nothing is created.
 */
export function createFirestorePaymentFlagStore(
  db: PaymentDatabase,
  options: FirestorePaymentStoreOptions = {},
): PaymentFlagStore {
  if (typeof (db as Partial<PaymentDatabase> | undefined)?.runTransaction !== 'function') {
    throw new TypeError('db must be a Firestore database');
  }
  const collection = options.collection ?? 'stripePayments';
  if (!COLLECTION.test(collection))
    throw new TypeError('collection is not a valid collection name');
  const refOf = (id: string) => {
    if (!PAYMENT_ID.test(id)) throw new TypeError('not a payment id');
    return db.collection(collection).doc(id);
  };
  const revisionsOf = (data: Record<string, unknown> | undefined): FlagRevisions => {
    if (data === undefined) return { refund: NO_RECORD, dispute: NO_RECORD };
    const at = (value: unknown) => (typeof value === 'number' ? value : 0);
    return {
      refund: revisionOf(data['refundRevision'], at(data['refundObservedAt'])),
      dispute: revisionOf(data['disputeRevision'], at(data['disputeObservedAt'])),
    };
  };
  return {
    async revision(paymentIntentId) {
      const ref = refOf(paymentIntentId);
      return db.runTransaction(async (transaction) =>
        revisionsOf((await transaction.get(ref)).data()),
      );
    },
    async applyFlags(paymentIntentId, flags, expected) {
      const ref = refOf(paymentIntentId);
      return db.runTransaction(async (transaction) => {
        const current = (await transaction.get(ref)).data();
        if (current === undefined) return 'missing';
        const stored = revisionsOf(current);
        const followLatest = flags.refundObservedAt !== undefined; // the refund fields follow the latest fetch, down as well as up
        if (
          (followLatest && expected.refund !== stored.refund) ||
          (flags.dispute !== undefined && expected.dispute !== stored.dispute)
        ) {
          return 'conflict';
        }
        const update: Record<string, unknown> = {};
        if (followLatest) {
          if (flags.refunded !== undefined) update['refunded'] = flags.refunded;
          if (flags.fullyRefunded !== undefined) update['fullyRefunded'] = flags.fullyRefunded;
          if (flags.amountRefunded !== undefined) update['amountRefunded'] = flags.amountRefunded;
          update['refundObservedAt'] = flags.refundObservedAt;
          update['refundRevision'] = randomUUID();
        } else {
          if (flags.refunded !== undefined)
            update['refunded'] = current['refunded'] === true || flags.refunded;
          if (flags.fullyRefunded !== undefined)
            update['fullyRefunded'] = current['fullyRefunded'] === true || flags.fullyRefunded;
          if (flags.amountRefunded !== undefined) {
            const was = current['amountRefunded'];
            update['amountRefunded'] =
              typeof was === 'number' ? Math.max(was, flags.amountRefunded) : flags.amountRefunded;
          }
        }
        if (flags.disputed !== undefined)
          update['disputed'] = current['disputed'] === true || flags.disputed;
        if (flags.dispute !== undefined) {
          update['disputeStatus'] = flags.dispute.status;
          update['disputeObservedAt'] = flags.dispute.observedAt;
          update['disputeRevision'] = randomUUID();
        }
        transaction.set(ref, update, { merge: true });
        return 'written';
      });
    },
  };
}
