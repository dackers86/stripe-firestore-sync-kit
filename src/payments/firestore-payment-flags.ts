import type { FirestorePaymentStoreOptions, PaymentDatabase } from './firestore-payment-store.js';
import type { PaymentFlags, PaymentFlagStore } from './types.js';

const COLLECTION = /^[A-Za-z][A-Za-z0-9_-]{0,99}$/;
const PAYMENT_ID = /^[A-Za-z0-9_]{1,200}$/;

/**
 * Flags on the payment documents that `createFirestorePaymentStore` writes (same collection, `stripePayments` by default).
 * One transaction reads the document, raises the flags and writes only those fields, so the payment's own fields are left as they are.
 * A flag never goes back down and a refunded amount never gets smaller, so events that arrive late or twice cannot undo a flag.
 * The dispute status is the exception that can change: it is written with the time its fetch began, and an earlier fetch never replaces a later one.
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
  return {
    async applyFlags(paymentIntentId: string, flags: PaymentFlags) {
      if (!PAYMENT_ID.test(paymentIntentId)) throw new TypeError('not a payment id');
      const ref = db.collection(collection).doc(paymentIntentId);
      return db.runTransaction(async (transaction) => {
        const current = (await transaction.get(ref)).data();
        if (current === undefined) return 'missing';
        const update: Record<string, unknown> = {};
        if (flags.refunded !== undefined)
          update['refunded'] = current['refunded'] === true || flags.refunded;
        if (flags.fullyRefunded !== undefined)
          update['fullyRefunded'] = current['fullyRefunded'] === true || flags.fullyRefunded;
        if (flags.disputed !== undefined)
          update['disputed'] = current['disputed'] === true || flags.disputed;
        if (flags.amountRefunded !== undefined) {
          const was = current['amountRefunded'];
          update['amountRefunded'] =
            typeof was === 'number' ? Math.max(was, flags.amountRefunded) : flags.amountRefunded;
        }
        if (flags.dispute !== undefined) {
          const seen = current['disputeObservedAt'];
          if (typeof seen !== 'number' || seen <= flags.dispute.observedAt) {
            update['disputeStatus'] = flags.dispute.status;
            update['disputeObservedAt'] = flags.dispute.observedAt;
          }
        }
        transaction.set(ref, update, { merge: true });
        return 'written';
      });
    },
  };
}
