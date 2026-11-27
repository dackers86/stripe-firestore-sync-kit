import type { EventHandler, HandlerSkip, WebhookEvent } from '../webhook/handler.js';
import type { PaymentFlags, PaymentFlagStore, FlagStripeClient } from './types.js';
import { isUserId } from '../user-id.js';
import type { ErasedUserStore } from '../erasure/erased-types.js';
import { assertErasedChoice, isErased } from '../erasure/is-erased.js';
import { clientMode, modeRefusal, withModeOnHandlers } from '../mode.js';

export interface FlagHandlersInput {
  readonly stripe: FlagStripeClient;
  readonly flags: PaymentFlagStore;
  /** The clock, in milliseconds since the epoch. Tests replace it. */
  readonly now?: () => number;
  /**
   * Required. The store that erasure writes to (see `createUserErasure`): an event for a user it names is skipped as `user_erased` and writes nothing, so a late
   * event cannot bring back the records of an erased user. Pass `false` only if no user is ever erased: events then write those records again.
   */
  readonly erased: ErasedUserStore | false;
  /**
   * Optional. Where flags go for a payment of a subscription invoice, which has no payment document (only payment mode writes the user id onto the
   * payment). Pass `createFirestorePaymentFlagStore(db, { collection: 'stripeInvoices' })` to flag the invoice documents of the invoice handlers.
   * Needs `stripe.invoices.forPayment` too. Without both, such an event is skipped as `no_user_id`.
   */
  readonly invoiceFlags?: PaymentFlagStore;
}

const CHARGE_ID = /^(ch|py)_[A-Za-z0-9_]{1,200}$/;
const DISPUTE_ID = /^(dp|du)_[A-Za-z0-9_]{1,200}$/;
const REFUND_ID = /^(re|pyr)_[A-Za-z0-9_]{1,200}$/;
const PAYMENT_ID = /^pi_[A-Za-z0-9_]{1,200}$/;
const DISPUTE_STATUS = new Set([
  'warning_needs_response',
  'warning_under_review',
  'warning_closed',
  'needs_response',
  'under_review',
  'appeal_needs_response',
  'appeal_under_review',
  'won',
  'lost',
  'prevented',
]);

function objectId(event: WebhookEvent): unknown {
  const data = event.data;
  if (typeof data !== 'object' || data === null) return undefined;
  const object = (data as { object?: unknown }).object;
  return typeof object === 'object' && object !== null
    ? (object as { id?: unknown }).id
    : undefined;
}

/**
 * The handlers for refunds and disputes, to be passed as `handlers` to the webhook handler: `charge.refunded`, `charge.dispute.created`,
 * `charge.dispute.updated` and `charge.dispute.closed`, and, when the client can fetch a refund, `refund.created`, `refund.updated`, `refund.failed` and `charge.refund.updated`. A dispute event also records the dispute's status word (`disputeStatus`, with the time of the fetch). They set flags on the payment document that the payment handlers write and decide nothing about money.
 *
 * An event only says which charge or dispute changed. The handler fetches it from Stripe again and flags what Stripe says now.
 * `charge.refunded` also covers partial refunds, so `refunded` means "some amount was refunded" and `fullyRefunded` is Stripe's own flag.
 * Flags only go up, so late or repeated events cannot undo them.
 *
 * When the payment has no document yet, the handler throws, nothing is recorded and Stripe delivers the event again once the payment
 * handler has written it. The exception is a payment that has no user id, which never gets a document: that event is skipped, unless it paid a
 * subscription invoice and `invoiceFlags` is given: then the flags go on the invoice document of the user named by the subscription metadata.
 */
export function createFlagHandlers(input: FlagHandlersInput): Record<string, EventHandler> {
  const client = input.stripe as Partial<FlagStripeClient> | undefined;
  if (
    typeof client?.charges?.retrieve !== 'function' ||
    typeof client.disputes?.retrieve !== 'function' ||
    typeof client.paymentIntents?.retrieve !== 'function'
  ) {
    throw new TypeError('stripe must provide charges, disputes and paymentIntents retrieve');
  }
  if (typeof (input.flags as Partial<PaymentFlagStore> | undefined)?.applyFlags !== 'function') {
    throw new TypeError('flags must provide applyFlags');
  }

  assertErasedChoice(input.erased);
  const mode = clientMode(input.stripe);

  async function flag(paymentId: string, flags: PaymentFlags): Promise<HandlerSkip | undefined> {
    if ((await input.flags.applyFlags(paymentId, flags)) === 'written') return undefined;
    const intent = await input.stripe.paymentIntents.retrieve(paymentId);
    const refused = modeRefusal(intent.livemode, mode);
    if (refused !== undefined) return { skipped: refused };
    const uid = (intent.metadata as Partial<Record<string, string>> | undefined)?.['firebaseUid'];
    if (!isUserId(uid)) return flagInvoice(paymentId, flags);
    if (await isErased(input.erased, uid)) return { skipped: 'user_erased' };
    throw new Error('the payment has no document yet'); // not recorded: Stripe delivers the event again
  }

  /** A payment with no user id may have paid a subscription invoice: the user is then the one on the invoice's subscription metadata. */
  async function flagInvoice(
    paymentId: string,
    flags: PaymentFlags,
  ): Promise<HandlerSkip | undefined> {
    const lookup = input.stripe.invoices?.forPayment.bind(input.stripe.invoices);
    if (lookup === undefined || input.invoiceFlags === undefined) return { skipped: 'no_user_id' };
    const invoice = await lookup(paymentId);
    if (invoice === null) return { skipped: 'no_user_id' };
    const refused = modeRefusal(invoice.livemode, mode);
    if (refused !== undefined) return { skipped: refused };
    const uid = (invoice.subscription_metadata as Partial<Record<string, string>> | null)?.[
      'firebaseUid'
    ];
    if (!isUserId(uid)) return { skipped: 'no_user_id' };
    if (await isErased(input.erased, uid)) return { skipped: 'user_erased' };
    if ((await input.invoiceFlags.applyFlags(invoice.id, flags)) === 'written') return undefined;
    throw new Error('the invoice has no document yet'); // not recorded: Stripe delivers the event again
  }

  const now = input.now ?? Date.now;

  /** Flags the payment from the charge as Stripe says it now: the refund fields follow this state, down as well as up. */
  async function flagFromCharge(chargeId: string): Promise<HandlerSkip | undefined> {
    const observedAt = now(); // taken before the fetch: a later fetch always carries a later time
    const charge = await input.stripe.charges.retrieve(chargeId);
    const refused = modeRefusal(charge.livemode, mode);
    if (refused !== undefined) return { skipped: refused };
    if (charge.id !== chargeId) return { skipped: 'object_mismatch' };
    if (typeof charge.payment_intent !== 'string' || !PAYMENT_ID.test(charge.payment_intent))
      return { skipped: 'no_payment_id' };
    return flag(charge.payment_intent, {
      refunded: charge.amount_refunded > 0,
      amountRefunded: charge.amount_refunded,
      fullyRefunded: charge.refunded,
      refundObservedAt: observedAt,
    });
  }

  const onRefund: EventHandler = async (event) => {
    const id = objectId(event);
    if (typeof id !== 'string' || !CHARGE_ID.test(id)) return { skipped: 'no_charge_id' };
    return flagFromCharge(id);
  };

  const retrieveRefund = input.stripe.refunds?.retrieve.bind(input.stripe.refunds);
  /** A refund event names a refund; the refund names its charge, and the charge says what is refunded now (a failed refund no longer counts). */
  const onRefundEvent: EventHandler = async (event) => {
    const id = objectId(event);
    if (typeof id !== 'string' || !REFUND_ID.test(id) || retrieveRefund === undefined)
      return { skipped: 'no_refund_id' };
    const refund = await retrieveRefund(id);
    if (refund.id !== id) return { skipped: 'object_mismatch' };
    if (typeof refund.charge !== 'string' || !CHARGE_ID.test(refund.charge))
      return { skipped: 'no_charge_id' };
    return flagFromCharge(refund.charge);
  };

  const onDispute: EventHandler = async (event) => {
    const id = objectId(event);
    if (typeof id !== 'string' || !DISPUTE_ID.test(id)) return { skipped: 'no_dispute_id' };
    const observedAt = now(); // taken before the fetch: a later fetch always carries a later time
    const dispute = await input.stripe.disputes.retrieve(id);
    const refused = modeRefusal(dispute.livemode, mode);
    if (refused !== undefined) return { skipped: refused };
    if (dispute.id !== id) return { skipped: 'object_mismatch' };
    let paymentId: string | null = dispute.payment_intent;
    if (paymentId === null && CHARGE_ID.test(dispute.charge)) {
      const charge = await input.stripe.charges.retrieve(dispute.charge);
      const chargeRefused = modeRefusal(charge.livemode, mode);
      if (chargeRefused !== undefined) return { skipped: chargeRefused };
      paymentId = charge.payment_intent;
    }
    if (typeof paymentId !== 'string' || !PAYMENT_ID.test(paymentId))
      return { skipped: 'no_payment_id' };
    const status = dispute.status;
    return flag(paymentId, {
      disputed: true,
      ...(status === undefined
        ? {}
        : {
            dispute: {
              status: typeof status === 'string' && DISPUTE_STATUS.has(status) ? status : null,
              observedAt,
            },
          }),
    });
  };

  return withModeOnHandlers(mode, {
    ...(retrieveRefund === undefined
      ? {}
      : {
          'refund.created': onRefundEvent,
          'refund.updated': onRefundEvent,
          'refund.failed': onRefundEvent,
          'charge.refund.updated': onRefundEvent,
        }),
    'charge.refunded': onRefund,
    'charge.dispute.created': onDispute,
    'charge.dispute.updated': onDispute,
    'charge.dispute.closed': onDispute,
  });
}
