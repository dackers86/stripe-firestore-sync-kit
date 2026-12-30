import { ownCustomerCheck, type CustomerMapping } from '../customers/own-customer.js';
import type { CustomerMetadata } from '../customers/extra-metadata.js';
import type { EventHandler, WebhookEvent } from '../webhook/handler.js';
import type { PaymentStore, PaymentStripeClient } from './types.js';
import { isUserId } from '../user-id.js';
import type { ErasedUserStore } from '../erasure/erased-types.js';
import { assertErasedChoice, isErased } from '../erasure/is-erased.js';
import { clientMode, modeRefusal, withModeOnHandlers } from '../mode.js';
import { retryOnConflict } from '../retry-on-conflict.js';
import { isNoCostOrder, noCostStateOf, paymentStateOf } from './payment-state.js';

export interface PaymentHandlersInput {
  readonly stripe: PaymentStripeClient;
  readonly payments: PaymentStore;
  /** The clock, in milliseconds since the epoch. Tests replace it. */
  readonly now?: () => number;
  /**
   * Required. The store that erasure writes to (see `createUserErasure`): an event for a user it names is skipped as `user_erased` and writes nothing, so a late
   * event cannot bring back the records of an erased user. Pass `false` only if no user is ever erased: events then write those records again.
   */
  readonly erased: ErasedUserStore | false;
  /**
   * Optional. The same `customerMetadata` the checkout functions and the subscription sync use. When set, the handler fetches the customer the object names and
   * stores nothing unless the customer carries every one of these entries exactly; any other is skipped as `not_own_customer`. Use it when two apps share one Stripe
   * account. It needs `stripe.customers.retrieve` (the clients of the kit have it) and costs one customer fetch for each event.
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

const PAYMENT_ID = /^pi_[A-Za-z0-9_]{1,200}$/;
const SESSION_ID = /^cs_[A-Za-z0-9_]{1,200}$/;

function objectOf(event: WebhookEvent): Record<string, unknown> | undefined {
  const data = event.data;
  if (typeof data !== 'object' || data === null) return undefined;
  const object = (data as { object?: unknown }).object;
  return typeof object === 'object' && object !== null && !Array.isArray(object)
    ? (object as Record<string, unknown>)
    : undefined;
}

/**
 * The handlers for one-off payments, to be passed as `handlers` to the webhook handler:
 * `payment_intent.succeeded`, `payment_intent.processing`, `payment_intent.payment_failed`, `payment_intent.canceled`, `checkout.session.completed` and the two events of delayed payment methods,
 * `checkout.session.async_payment_succeeded` and `checkout.session.async_payment_failed` (all three Checkout events for payment mode only).
 *
 * An event only says which payment changed. The handler fetches the PaymentIntent from Stripe again and writes what Stripe says now,
 * never what the event body says, so a stale, replayed or forged body cannot set a status. A payment with no user id in its metadata
 * is skipped (nothing is written); a fetched object that is not in the mode of the client, or not the payment the event named, is skipped too.
 *
 * The three Checkout events are shared with subscription sessions: this handler skips those with the code `not_a_payment`, so a
 * caller that also handles subscriptions should call both handlers for that event type. A delayed payment method settles after the
 * session completes: the completion writes `processing`, and the asynchronous event brings the fetched result.
 *
 * A session with nothing to pay, such as one with a 100% promotion code, has no PaymentIntent. When the client has `noCostSessions`,
 * the session is fetched again. If Stripe says it is complete and `paid` or `no_payment_required`, with a total of 0 and no PaymentIntent, a
 * `succeeded` record with amount 0 is written under the session id.
 */
export function createPaymentHandlers(input: PaymentHandlersInput): Record<string, EventHandler> {
  if (
    typeof (input.stripe as Partial<PaymentStripeClient> | undefined)?.paymentIntents?.retrieve !==
    'function'
  ) {
    throw new TypeError('stripe must provide paymentIntents.retrieve');
  }
  const given = input.payments as Partial<PaymentStore> | undefined;
  if (typeof given?.revision !== 'function' || typeof given.apply !== 'function') {
    throw new TypeError('payments must provide revision and apply');
  }
  assertErasedChoice(input.erased);
  const isOwn = ownCustomerCheck(input.stripe, input.customerMetadata, input.customerMapping);
  const now = input.now ?? Date.now;
  const mode = clientMode(input.stripe);

  async function syncPayment(id: unknown) {
    if (typeof id !== 'string' || !PAYMENT_ID.test(id)) return { skipped: 'no_payment_id' };
    return retryOnConflict(() => syncOnce(id));
  }

  /** One attempt: the revision, then the fetch, then the write. */
  async function syncOnce(id: string) {
    const revision = await input.payments.revision(id); // read before the fetch
    const observedAt = now();
    const intent = await input.stripe.paymentIntents.retrieve(id);
    const refused = modeRefusal(intent.livemode, mode);
    if (refused !== undefined) return { skipped: refused };
    if (intent.id !== id) return { skipped: 'object_mismatch' };
    const uid = (intent.metadata as Partial<Record<string, string>> | undefined)?.['firebaseUid'];
    if (!isUserId(uid)) return { skipped: 'no_user_id' };
    if (isOwn !== undefined && !(await isOwn(intent.customer)))
      return { skipped: 'not_own_customer' };
    if (await isErased(input.erased, uid)) return { skipped: 'user_erased' };
    const state = paymentStateOf(intent, uid, observedAt);
    const written = await input.payments.apply(id, state, revision);
    return written === 'conflict' ? written : undefined;
  }

  /** One attempt for an order with nothing to pay: the same order of reads as for a payment, keyed by the session id. */
  async function syncNoCost(
    id: string,
    sessions: NonNullable<PaymentStripeClient['noCostSessions']>,
  ) {
    const revision = await input.payments.revision(id); // read before the fetch
    const observedAt = now();
    const session = await sessions.retrieve(id);
    const refused = modeRefusal(session.livemode, mode);
    if (refused !== undefined) return { skipped: refused };
    if (session.id !== id) return { skipped: 'object_mismatch' };
    if (!isNoCostOrder(session)) return { skipped: 'no_payment_id' };
    const uid = session.metadata?.['firebaseUid'];
    if (!isUserId(uid)) return { skipped: 'no_user_id' };
    if (isOwn !== undefined && !(await isOwn(session.customer)))
      return { skipped: 'not_own_customer' };
    if (await isErased(input.erased, uid)) return { skipped: 'user_erased' };
    const state = noCostStateOf(session, uid, observedAt);
    if (state === undefined) return { skipped: 'no_payment_id' };
    const written = await input.payments.apply(id, state, revision);
    return written === 'conflict' ? written : undefined;
  }

  const onPaymentIntent: EventHandler = (event) => syncPayment(objectOf(event)?.['id']);
  const onCheckoutSession: EventHandler = (event) => {
    const session = objectOf(event);
    if (session?.['mode'] !== 'payment') return Promise.resolve({ skipped: 'not_a_payment' });
    const id = session['id'];
    const sessions = input.stripe.noCostSessions;
    if (
      (session['payment_intent'] ?? null) === null &&
      sessions !== undefined &&
      typeof id === 'string' &&
      SESSION_ID.test(id)
    ) {
      return retryOnConflict(() => syncNoCost(id, sessions));
    }
    return syncPayment(session['payment_intent']);
  };
  return withModeOnHandlers(mode, {
    'payment_intent.succeeded': onPaymentIntent,
    'payment_intent.processing': onPaymentIntent,
    'payment_intent.payment_failed': onPaymentIntent,
    'payment_intent.canceled': onPaymentIntent,
    'checkout.session.completed': onCheckoutSession,
    'checkout.session.async_payment_succeeded': onCheckoutSession,
    'checkout.session.async_payment_failed': onCheckoutSession,
  });
}
