import type { PaymentIntentObject, PaymentState } from './types.js';

const ERROR_CODE = /^[a-z0-9_]{1,60}$/;
const PRICE_ID = /^price_[A-Za-z0-9_]{1,200}$/;
const QUANTITY = /^[1-9][0-9]{0,3}$|^10000$/;

/** What the kit keeps about a fetched PaymentIntent of a known user. Shared by the payment handlers and the flag handlers, so a payment document has one shape. */
export function paymentStateOf(
  intent: PaymentIntentObject,
  uid: string,
  observedAt: number,
): PaymentState {
  const code = intent.last_payment_error?.code;
  const priceId: unknown = intent.metadata['kitPriceId'];
  const quantity: unknown = intent.metadata['kitQuantity'];
  return {
    status: intent.status,
    amount: intent.amount,
    currency: intent.currency,
    firebaseUid: uid,
    ...(typeof intent.customer === 'string' ? { customerId: intent.customer } : {}),
    ...(typeof priceId === 'string' && PRICE_ID.test(priceId) ? { priceId } : {}),
    ...(typeof quantity === 'string' && QUANTITY.test(quantity)
      ? { quantity: Number(quantity) }
      : {}),
    created: intent.created,
    observedAt,
    failureCode: typeof code === 'string' && ERROR_CODE.test(code) ? code : null,
  };
}
