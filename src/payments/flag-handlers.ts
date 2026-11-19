import type { EventHandler, HandlerSkip, WebhookEvent } from '../webhook/handler.js';
import type { PaymentFlags, PaymentFlagStore, FlagStripeClient } from './types.js';

export interface FlagHandlersInput {
  readonly stripe: FlagStripeClient;
  readonly flags: PaymentFlagStore;
}

const CHARGE_ID = /^(ch|py)_[A-Za-z0-9_]{1,200}$/;
const DISPUTE_ID = /^(dp|du)_[A-Za-z0-9_]{1,200}$/;
const PAYMENT_ID = /^pi_[A-Za-z0-9_]{1,200}$/;
const USER_ID = /^[A-Za-z0-9_.:@-]{1,128}$/;

function objectId(event: WebhookEvent): unknown {
  const data = event.data;
  if (typeof data !== 'object' || data === null) return undefined;
  const object = (data as { object?: unknown }).object;
  return typeof object === 'object' && object !== null
    ? (object as { id?: unknown }).id
    : undefined;
}

/**
 * The handlers for refunds and disputes, to be passed as `handlers` to the webhook handler: `charge.refunded` and
 * `charge.dispute.created`. They set flags on the payment document that the payment handlers write and decide nothing about money.
 *
 * An event only says which charge or dispute changed. The handler fetches it from Stripe again and flags what Stripe says now.
 * `charge.refunded` also covers partial refunds, so `refunded` means "some amount was refunded" and `fullyRefunded` is Stripe's own flag.
 * Flags only go up, so late or repeated events cannot undo them.
 *
 * When the payment has no document yet, the handler throws, nothing is recorded and Stripe delivers the event again once the payment
 * handler has written it. The exception is a payment that has no user id, which never gets a document: that event is skipped.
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

  async function flag(paymentId: string, flags: PaymentFlags): Promise<HandlerSkip | undefined> {
    if ((await input.flags.applyFlags(paymentId, flags)) === 'written') return undefined;
    const intent = await input.stripe.paymentIntents.retrieve(paymentId);
    if (intent.livemode) return { skipped: 'live_object' };
    const uid = (intent.metadata as Partial<Record<string, string>> | undefined)?.['firebaseUid'];
    if (typeof uid !== 'string' || !USER_ID.test(uid)) return { skipped: 'no_user_id' };
    throw new Error('the payment has no document yet'); // not recorded: Stripe delivers the event again
  }

  const onRefund: EventHandler = async (event) => {
    const id = objectId(event);
    if (typeof id !== 'string' || !CHARGE_ID.test(id)) return { skipped: 'no_charge_id' };
    const charge = await input.stripe.charges.retrieve(id);
    if (charge.livemode) return { skipped: 'live_object' };
    if (charge.id !== id) return { skipped: 'object_mismatch' };
    if (typeof charge.payment_intent !== 'string' || !PAYMENT_ID.test(charge.payment_intent))
      return { skipped: 'no_payment_id' };
    return flag(charge.payment_intent, {
      refunded: charge.amount_refunded > 0,
      amountRefunded: charge.amount_refunded,
      fullyRefunded: charge.refunded,
    });
  };

  const onDispute: EventHandler = async (event) => {
    const id = objectId(event);
    if (typeof id !== 'string' || !DISPUTE_ID.test(id)) return { skipped: 'no_dispute_id' };
    const dispute = await input.stripe.disputes.retrieve(id);
    if (dispute.livemode) return { skipped: 'live_object' };
    if (dispute.id !== id) return { skipped: 'object_mismatch' };
    let paymentId: string | null = dispute.payment_intent;
    if (paymentId === null && CHARGE_ID.test(dispute.charge)) {
      const charge = await input.stripe.charges.retrieve(dispute.charge);
      if (charge.livemode) return { skipped: 'live_object' };
      paymentId = charge.payment_intent;
    }
    if (typeof paymentId !== 'string' || !PAYMENT_ID.test(paymentId))
      return { skipped: 'no_payment_id' };
    return flag(paymentId, { disputed: true });
  };

  return { 'charge.refunded': onRefund, 'charge.dispute.created': onDispute };
}
