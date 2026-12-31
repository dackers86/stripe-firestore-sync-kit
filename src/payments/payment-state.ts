import type { NoCostSessionObject, PaymentIntentObject, PaymentState } from './types.js';

const ERROR_CODE = /^[a-z0-9_]{1,60}$/;
const PRICE_ID = /^price_[A-Za-z0-9_]{1,200}$/;
const QUANTITY = /^[1-9][0-9]{0,3}$|^10000$/;

/** The price id and the quantity the kit wrote into the metadata of a payment or of its session, each only when it has the shape the kit writes. */
function priceRecordOf(
  metadata: Readonly<Record<string, string>> | null,
): Pick<PaymentState, 'priceId' | 'quantity'> {
  const priceId: unknown = metadata?.['kitPriceId'];
  const quantity: unknown = metadata?.['kitQuantity'];
  return {
    ...(typeof priceId === 'string' && PRICE_ID.test(priceId) ? { priceId } : {}),
    ...(typeof quantity === 'string' && QUANTITY.test(quantity)
      ? { quantity: Number(quantity) }
      : {}),
  };
}

/** What the kit keeps about a fetched PaymentIntent of a known user. Shared by the payment handlers and the flag handlers, so a payment document has one shape. */
export function paymentStateOf(
  intent: PaymentIntentObject,
  uid: string,
  observedAt: number,
): PaymentState {
  const code = intent.last_payment_error?.code;
  return {
    status: intent.status,
    amount: intent.amount,
    currency: intent.currency,
    firebaseUid: uid,
    ...(typeof intent.customer === 'string' ? { customerId: intent.customer } : {}),
    ...priceRecordOf(intent.metadata),
    created: intent.created,
    observedAt,
    failureCode: typeof code === 'string' && ERROR_CODE.test(code) ? code : null,
  };
}

/** Whether the session is a completed order with nothing to pay, such as one with a 100% promotion code: no PaymentIntent, a total of 0. */
export function isNoCostOrder(session: NoCostSessionObject): boolean {
  return (
    session.status === 'complete' &&
    (session.payment_status === 'paid' || session.payment_status === 'no_payment_required') &&
    session.payment_intent === null &&
    session.amount_total === 0 &&
    session.currency !== null
  );
}

/**
 * What the kit keeps about such an order: a `succeeded` record with amount 0, or undefined when the session is not one. Shared by the payment
 * handlers and the confirm call, so the record is the same whichever of them writes it first.
 */
export function noCostStateOf(
  session: NoCostSessionObject,
  uid: string,
  observedAt: number,
): PaymentState | undefined {
  if (!isNoCostOrder(session) || session.currency === null) return undefined;
  return {
    status: 'succeeded',
    amount: 0,
    currency: session.currency,
    firebaseUid: uid,
    ...(typeof session.customer === 'string' ? { customerId: session.customer } : {}),
    ...priceRecordOf(session.metadata),
    created: session.created,
    observedAt,
    failureCode: null,
  };
}
