import type { EventHandler, HandlerSkip, WebhookEvent } from '../webhook/handler.js';
import type {
  DisputeObject,
  PaymentFlags,
  PaymentFlagStore,
  PaymentStore,
  FlagStripeClient,
} from './types.js';
import { paymentStateOf } from './payment-state.js';
import { isUserId } from '../user-id.js';
import { ownCustomerCheck, type CustomerMapping } from '../customers/own-customer.js';
import type { CustomerMetadata } from '../customers/extra-metadata.js';
import type { ErasedUserStore } from '../erasure/erased-types.js';
import { assertErasedChoice, isErased } from '../erasure/is-erased.js';
import { clientMode, modeRefusal, withModeOnHandlers } from '../mode.js';
import { retryOnConflict } from '../retry-on-conflict.js';
import { EventWaitError } from '../webhook/wait.js';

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
  /**
   * Optional. The store of the payment handlers. With it, a refund or dispute of a payment of a known user that still has no document after a week
   * writes the payment document from the PaymentIntent it has just fetched and then sets the flag, so the flag is not lost when the payment is written
   * late (a later backfill, for example). Without it such an event is skipped as `payment_not_recorded` and its flag is not set.
   */
  readonly payments?: PaymentStore;
  /**
   * Optional. The same `customerMetadata` the checkout functions and the subscription sync use, for two apps that share one Stripe account. When set, a payment
   * or invoice that has no document yet is waited for or written only when its customer carries every one of these entries exactly; any other is skipped as
   * `not_own_customer`. A document that exists is flagged without reading the customer. The client must then provide `customers.retrieve`
   * (`createFlagStripeClient` does).
   */
  readonly customerMetadata?: CustomerMetadata;
  /**
   * Optional, off by default; it adds to `customerMetadata` and does nothing without it. The user-to-customer mapping this deployment keeps (the store the
   * checkout functions use; only its `get` is called). With it, a customer without the `customerMetadata` entries still counts as this deployment's own when the
   * mapping holds that exact customer for the user id in the customer's own metadata. Only the mapping is read, never a stored customer record. Use it for
   * customers made before `customerMetadata` was set.
   */
  readonly customerMapping?: CustomerMapping;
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

/** How long a refund or dispute event waits for the payment document before it is skipped (`payment_not_recorded`): seven days. */
const PAYMENT_WAIT_MS = 7 * 24 * 3600 * 1000;

/**
 * The handlers for refunds and disputes, to be passed as `handlers` to the webhook handler: `charge.refunded`, `charge.dispute.created`,
 * `charge.dispute.updated` and `charge.dispute.closed`, and, when the client can fetch a refund, `refund.created`, `refund.updated`, `refund.failed` and `charge.refund.updated`. A dispute event also records the dispute's status word (`disputeStatus`, with the time of the fetch). They set flags on the payment document that the payment handlers write and decide nothing about money.
 *
 * An event only says which charge or dispute changed. The handler fetches it from Stripe again and flags what Stripe says now.
 * `charge.refunded` also covers partial refunds, so `refunded` means "some amount was refunded" and `fullyRefunded` is Stripe's own flag.
 * Flags only go up, so late or repeated events cannot undo them.
 *
 * When the payment has no document yet, the handler throws, nothing is recorded and Stripe delivers the event again once the payment
 * handler has written it. When the charge (a dispute: the dispute) is seven days old or more and the payment still has no document, the handler writes the document from the PaymentIntent it fetched
 * and flags it, when the `payments` store is given; else the event is skipped (`payment_not_recorded`) so that Stripe stops delivering it. An invoice whose charge (a dispute: the dispute) is seven days old or
 * more and still has no document is skipped (`invoice_not_recorded`): the invoice handlers write that document, and it is not written here. The exception is a payment that has no user id, which never gets a document: that event is skipped, unless it paid a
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
  const usable = (store: unknown): boolean => {
    const given = store as Partial<PaymentFlagStore> | undefined;
    return typeof given?.revision === 'function' && typeof given.applyFlags === 'function';
  };
  if (!usable(input.flags)) throw new TypeError('flags must provide revision and applyFlags');
  if (input.invoiceFlags !== undefined && !usable(input.invoiceFlags)) {
    throw new TypeError('invoiceFlags must provide revision and applyFlags');
  }

  assertErasedChoice(input.erased);
  const isOwn = ownCustomerCheck(input.stripe, input.customerMetadata, input.customerMapping);
  const mode = clientMode(input.stripe);

  /** The flags as Stripe has them now, or why nothing is to be written. */
  type Read = () => Promise<PaymentFlags | HandlerSkip>;

  /** Reads the revisions, then Stripe, then writes; starts over when the document's flags changed meanwhile. */
  const write = (store: PaymentFlagStore, id: string, read: Read) =>
    retryOnConflict(async () => {
      const expected = await store.revision(id); // read before the fetch
      const flags = await read();
      return 'skipped' in flags ? flags : store.applyFlags(id, flags, expected);
    });

  /** `paidAt` is when the payment was made, in seconds: the one-week wait is counted from it, not from the PaymentIntent's creation. */
  async function flag(
    paymentId: string,
    paidAt: number,
    read: Read,
  ): Promise<HandlerSkip | undefined> {
    const written = await write(input.flags, paymentId, read);
    if (written === 'written') return undefined;
    if (written !== 'missing') return written;
    const intent = await input.stripe.paymentIntents.retrieve(paymentId);
    const refused = modeRefusal(intent.livemode, mode);
    if (refused !== undefined) return { skipped: refused };
    const uid = (intent.metadata as Partial<Record<string, string>> | undefined)?.['firebaseUid'];
    if (!isUserId(uid)) return flagInvoice(paymentId, paidAt, read);
    if (isOwn !== undefined && !(await isOwn(intent.customer)))
      return { skipped: 'not_own_customer' };
    if (await isErased(input.erased, uid)) return { skipped: 'user_erased' };
    // a payment that is still not written after a week is not going to be: answer 200 instead of 500 for the rest of Stripe's retries
    if (now() - paidAt * 1000 >= PAYMENT_WAIT_MS) {
      const payments = input.payments;
      if (payments === undefined) return { skipped: 'payment_not_recorded' };
      // write the document from the payment just fetched, so the flag is kept and a later write of the payment finds it
      const revision = await payments.revision(paymentId);
      await payments.apply(paymentId, paymentStateOf(intent, uid, now()), revision);
      const again = await write(input.flags, paymentId, read);
      if (again === 'written') return undefined;
      if (again !== 'missing') return again;
    }
    throw new EventWaitError('the payment has no document yet'); // not recorded: Stripe delivers the event again
  }

  /** A payment with no user id may have paid a subscription invoice: the user is then the one on the invoice's subscription metadata. */
  async function flagInvoice(
    paymentId: string,
    paidAt: number,
    read: Read,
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
    // the invoice is known only now: its revisions are read, and then Stripe is asked again
    const written = await write(input.invoiceFlags, invoice.id, read);
    if (written === 'written') return undefined;
    if (written !== 'missing') return written;
    if (isOwn !== undefined && !(await isOwn(invoice.customer)))
      return { skipped: 'not_own_customer' };
    // an invoice that is still not written a week after its payment is not going to be (it was paid before the kit was installed, for example): skip it, as for a payment.
    // The week is counted from the payment (`paidAt`, seconds), not from the invoice's or the PaymentIntent's creation: an old invoice that is paid now still waits for its document.
    if (now() - paidAt * 1000 >= PAYMENT_WAIT_MS) return { skipped: 'invoice_not_recorded' };
    throw new EventWaitError('the invoice has no document yet'); // not recorded: Stripe delivers the event again
  }

  const now = input.now ?? Date.now;

  /** The charge as Stripe says it now, with the payment it belongs to, or why it is not used. */
  async function readCharge(
    chargeId: string,
  ): Promise<
    | HandlerSkip
    | { readonly paymentId: string; readonly paidAt: number; readonly flags: PaymentFlags }
  > {
    const observedAt = now();
    const charge = await input.stripe.charges.retrieve(chargeId);
    const refused = modeRefusal(charge.livemode, mode);
    if (refused !== undefined) return { skipped: refused };
    if (charge.id !== chargeId) return { skipped: 'object_mismatch' };
    if (typeof charge.payment_intent !== 'string' || !PAYMENT_ID.test(charge.payment_intent))
      return { skipped: 'no_payment_id' };
    return {
      paymentId: charge.payment_intent,
      paidAt: charge.created,
      flags: {
        refunded: charge.amount_refunded > 0,
        amountRefunded: charge.amount_refunded,
        fullyRefunded: charge.refunded,
        refundObservedAt: observedAt,
      } satisfies PaymentFlags,
    };
  }

  /**
   * Flags the payment from the charge as Stripe says it now: the refund fields follow this state, down as well as up. The first read names the
   * payment; what is written is read again, after the document's revision.
   */
  async function flagFromCharge(chargeId: string): Promise<HandlerSkip | undefined> {
    const first = await readCharge(chargeId);
    if ('skipped' in first) return first;
    return flag(first.paymentId, first.paidAt, async () => {
      const charge = await readCharge(chargeId);
      if ('skipped' in charge) return charge;
      return charge.paymentId === first.paymentId ? charge.flags : { skipped: 'object_mismatch' };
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

  /** The dispute as Stripe says it now, or why it is not used. */
  async function readDispute(
    id: string,
  ): Promise<HandlerSkip | { readonly dispute: DisputeObject; readonly flags: PaymentFlags }> {
    const observedAt = now();
    const dispute = await input.stripe.disputes.retrieve(id);
    const refused = modeRefusal(dispute.livemode, mode);
    if (refused !== undefined) return { skipped: refused };
    if (dispute.id !== id) return { skipped: 'object_mismatch' };
    const status = dispute.status;
    const flags: PaymentFlags = {
      disputed: true,
      ...(status === undefined
        ? {}
        : {
            dispute: {
              status: typeof status === 'string' && DISPUTE_STATUS.has(status) ? status : null,
              observedAt,
            },
          }),
    };
    return { dispute, flags };
  }

  const onDispute: EventHandler = async (event) => {
    const id = objectId(event);
    if (typeof id !== 'string' || !DISPUTE_ID.test(id)) return { skipped: 'no_dispute_id' };
    const first = await readDispute(id);
    if ('skipped' in first) return first;
    const { dispute } = first;
    let paymentId: string | null = dispute.payment_intent;
    // The week is counted from the charge, as for a refund: a dispute is opened after the payment, so counting from the dispute would hold an old payment for longer.
    let paidAt = dispute.created;
    if (CHARGE_ID.test(dispute.charge)) {
      const charge = await input.stripe.charges.retrieve(dispute.charge);
      const chargeRefused = modeRefusal(charge.livemode, mode);
      if (chargeRefused !== undefined) return { skipped: chargeRefused };
      paidAt = charge.created;
      paymentId ??= charge.payment_intent;
    }
    if (typeof paymentId !== 'string' || !PAYMENT_ID.test(paymentId))
      return { skipped: 'no_payment_id' };
    return flag(paymentId, paidAt, async () => {
      const again = await readDispute(id);
      return 'skipped' in again ? again : again.flags;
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
