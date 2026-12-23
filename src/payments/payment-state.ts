import type { PaymentIntentObject, PaymentState } from './types.js';

const ERROR_CODE = /^[a-z0-9_]{1,60}$/;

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
    created: intent.created,
    observedAt,
    failureCode: typeof code === 'string' && ERROR_CODE.test(code) ? code : null,
  };
}
