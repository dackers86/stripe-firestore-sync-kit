import { assertErasedChoice, isErased } from '../erasure/is-erased.js';
import { answerRefusal, clientMode, modeRefusal } from '../mode.js';
import { noCostStateOf, paymentStateOf } from '../payments/payment-state.js';
import type { PaymentStore, PaymentStripeClient, SessionStripeClient } from '../payments/types.js';
import { retryOnConflict, WriteConflictError } from '../retry-on-conflict.js';
import { faultEntry, isRejectedByStripe } from '../stripe-fault.js';
import {
  assertSubscriptionStore,
  assertUnlinkedRevision,
  syncSubscription,
  type SubscriptionSyncOptions,
} from '../subscriptions/sync.js';
import { isUserId } from '../user-id.js';
import type { PortalCustomerStore } from '../portal/types.js';

/** Fixed answers. A refusal carries one of these codes and nothing else: no message, no value from the request. */
export type ConfirmCheckoutErrorCode =
  | 'unauthenticated'
  /** The user was erased: the sign-in token is older than the erasure. */
  | 'user_erased'
  | 'invalid_request'
  /** No such session for this user's customer. A session of someone else gets the same answer as one that does not exist. */
  | 'session_not_found'
  /** The session is open or expired: nothing was bought through it. */
  | 'session_not_complete'
  /** The session is complete and has no subscription, for example a one-time payment. */
  | 'not_a_subscription'
  /** Stripe no longer has the subscription, or it has no user id, so nothing was stored for the user. */
  | 'not_synced'
  | 'upstream_error'
  /** Stripe refused the call in a way that trying again cannot fix: a revoked key or a key without the permission. */
  | 'upstream_rejected'
  | 'live_mode_refused'
  | 'mode_mismatch';

export type ConfirmCheckoutResult =
  | { readonly ok: true; readonly subscriptionId: string }
  | { readonly ok: false; readonly code: ConfirmCheckoutErrorCode };

/** The answer when the confirm call also takes one-off payment sessions (the `payments` option): a subscription session or a payment session. */
export type ConfirmCheckoutOrPaymentResult =
  | { readonly ok: true; readonly subscriptionId: string }
  | { readonly ok: true; readonly paymentId: string }
  | { readonly ok: false; readonly code: ConfirmCheckoutErrorCode };

/** What the confirm call needs to store a one-off payment: the parts the webhook gives `createPaymentHandlers`. */
export interface ConfirmPaymentOptions {
  /** From `createPaymentStripeClient(secretKey)`, in the same mode as the session client. */
  readonly stripe: PaymentStripeClient;
  readonly payments: PaymentStore;
  /** The clock, in milliseconds since the epoch. Tests replace it. */
  readonly now?: () => number;
}

/** A log line: a fixed code. Never a user id, customer, session or message. */
export interface ConfirmCheckoutLogEntry {
  readonly code: ConfirmCheckoutErrorCode | 'session_confirmed';
  /** For a failed call: the class of the error, never its message. */
  readonly errorClass?: string;
  /** For a failed call: the code it gave, when it is a short plain token. */
  readonly errorCode?: string;
}

export interface ConfirmCheckoutOptions {
  /** From `createSessionStripeClient(secretKey)`. */
  readonly stripe: SessionStripeClient;
  /** The customer mapping, read only. */
  readonly customers: PortalCustomerStore;
  /**
   * The options the webhook gives `createSubscriptionHandlers`: the same source, store, hook and erased-user store, so that a confirmed session is
   * stored exactly as an event would store it.
   */
  readonly sync: SubscriptionSyncOptions;
  readonly log?: (entry: ConfirmCheckoutLogEntry) => void;
  /**
   * Optional, and off unless given. With it, a completed payment mode session of the user is stored as the webhook would store its payment, and the
   * call answers `{ ok: true, paymentId }`. Without it a payment session is answered `not_a_subscription`, as before.
   */
  readonly payments?: ConfirmPaymentOptions | undefined;
}

/** What the caller supplies. `uid` is the verified id from the auth context, never from the request data. */
export interface ConfirmCheckoutRequest {
  readonly uid: string | undefined;
  readonly sessionId?: unknown;
}

const SESSION_ID = /^cs_[A-Za-z0-9_]{1,200}$/;
const SUBSCRIPTION_ID = /^sub_[A-Za-z0-9_]{1,200}$/;
const PAYMENT_ID = /^pi_[A-Za-z0-9_]{1,200}$/;

function assertParts(options: ConfirmCheckoutOptions): void {
  const client = options.stripe as { checkout?: { sessions?: { retrieve?: unknown } } } | undefined;
  if (typeof client?.checkout?.sessions?.retrieve !== 'function') {
    throw new TypeError('stripe must provide checkout.sessions.retrieve');
  }
  const customers = options.customers as Partial<PortalCustomerStore> | undefined;
  if (typeof customers?.get !== 'function') throw new TypeError('customers must provide get');
  const sync = options.sync as Partial<SubscriptionSyncOptions> | undefined;
  if (typeof sync?.source?.retrieve !== 'function') {
    throw new TypeError('sync.source must provide retrieve');
  }
  assertErasedChoice(sync.erased);
  assertSubscriptionStore(sync.store);
  assertUnlinkedRevision(sync.unlinked);
  if (options.payments !== undefined) {
    const payments = options.payments as {
      stripe?: { paymentIntents?: { retrieve?: unknown } };
      payments?: Partial<PaymentStore>;
    };
    if (typeof payments.stripe?.paymentIntents?.retrieve !== 'function') {
      throw new TypeError('payments.stripe must provide paymentIntents.retrieve');
    }
    const store = payments.payments;
    if (typeof store?.revision !== 'function' || typeof store.apply !== 'function') {
      throw new TypeError('payments.payments must provide revision and apply');
    }
  }
}

/** Whether the stored record of the subscription is for this user and customer, read once; nothing that cannot be read counts as yes. */
async function storedForUser(
  options: ConfirmCheckoutOptions,
  subscriptionId: string,
  uid: string,
  customerId: string | undefined,
): Promise<'yes' | 'no' | 'erased'> {
  try {
    const stored = await options.sync.store.storedUser?.(subscriptionId);
    if (stored === undefined || stored.uid !== uid || stored.customerId !== customerId) return 'no';
    return (await isErased(options.sync.erased, uid)) ? 'erased' : 'yes';
  } catch {
    return 'no';
  }
}

function isMissing(error: unknown): boolean {
  return (error as { code?: unknown } | null | undefined)?.code === 'resource_missing';
}

/**
 * Builds the function behind a success page: it takes the id of a Checkout session and stores the subscription that session made, without
 * waiting for the webhook. It reads the session from Stripe and refuses it unless its customer is the one mapped to the verified user id; an
 * email address or anything else in the request is never used. The subscription is then fetched and written by the same steps as a webhook
 * event, `afterWrite` included, so a claims hook has run by the time the call answers `ok`. It does not replace the webhook, and it does no rate
 * limiting: the caller applies that, for example per user.
 */
export function createCheckoutConfirmation(
  options: ConfirmCheckoutOptions & { readonly payments?: undefined },
): (request: ConfirmCheckoutRequest) => Promise<ConfirmCheckoutResult>;
// A `payments` value that may be undefined can answer a payment, so its answer type holds both.
export function createCheckoutConfirmation(
  options: ConfirmCheckoutOptions,
): (request: ConfirmCheckoutRequest) => Promise<ConfirmCheckoutOrPaymentResult>;
export function createCheckoutConfirmation(
  options: ConfirmCheckoutOptions,
): (request: ConfirmCheckoutRequest) => Promise<ConfirmCheckoutOrPaymentResult> {
  assertParts(options);
  const mode = clientMode(options.stripe);
  if (options.payments !== undefined && clientMode(options.payments.stripe) !== mode) {
    throw new TypeError('payments.stripe must be in the same mode as stripe');
  }

  const say = (entry: ConfirmCheckoutLogEntry): void => {
    try {
      options.log?.(entry);
    } catch {
      /* a failing logger never changes an answer */
    }
  };
  const refuse = (
    code: ConfirmCheckoutErrorCode,
    error?: unknown,
  ): { readonly ok: false; readonly code: ConfirmCheckoutErrorCode } => {
    say({ code, ...(error === undefined ? {} : faultEntry(error)) });
    return { ok: false, code };
  };

  /**
   * Stores the payment of a payment mode session of this user, as a webhook event would: the PaymentIntent is fetched again from Stripe, and
   * what Stripe says now is written, never what the session says. It must be in the mode of the client, belong to this user and not to an erased one.
   */
  const confirmPayment = async (
    parts: ConfirmPaymentOptions,
    uid: string,
    intentId: string | null | undefined,
    sessionId: string,
    customer: string,
  ): Promise<ConfirmCheckoutOrPaymentResult> => {
    if (intentId === null || intentId === undefined) {
      return confirmNoCost(parts, uid, sessionId, customer);
    }
    if (typeof intentId !== 'string' || !PAYMENT_ID.test(intentId)) return refuse('not_synced');
    const now = parts.now ?? Date.now;
    const attempt = async (): Promise<'conflict' | ConfirmCheckoutErrorCode | undefined> => {
      const revision = await parts.payments.revision(intentId); // read before the fetch
      const observedAt = now();
      const intent = await parts.stripe.paymentIntents.retrieve(intentId);
      const refused = modeRefusal(intent.livemode, mode);
      if (refused !== undefined)
        return refused === 'live_object' ? 'live_mode_refused' : 'mode_mismatch';
      if (intent.id !== intentId) return 'not_synced';
      const owner = (intent.metadata as Partial<Record<string, string>> | undefined)?.[
        'firebaseUid'
      ];
      if (owner !== uid) return 'session_not_found';
      if (await isErased(options.sync.erased, uid)) return 'user_erased';
      const written = await parts.payments.apply(
        intentId,
        paymentStateOf(intent, uid, observedAt),
        revision,
      );
      return written === 'conflict' ? written : undefined;
    };
    const problem = await retryOnConflict(attempt);
    if (problem !== undefined) return refuse(problem);
    if (await isErased(options.sync.erased, uid)) return refuse('user_erased');
    say({ code: 'session_confirmed' });
    return { ok: true, paymentId: intentId };
  };

  /**
   * Stores a completed order with nothing to pay, such as one with a 100% promotion code, which has no PaymentIntent: the session is fetched
   * again and written under its id, as the payment handlers write it. Without `noCostSessions` on the payment client it stays `not_synced`.
   */
  const confirmNoCost = async (
    parts: ConfirmPaymentOptions,
    uid: string,
    sessionId: string,
    customer: string,
  ): Promise<ConfirmCheckoutOrPaymentResult> => {
    const sessions = parts.stripe.noCostSessions;
    if (sessions === undefined) return refuse('not_synced');
    const now = parts.now ?? Date.now;
    const attempt = async (): Promise<'conflict' | ConfirmCheckoutErrorCode | undefined> => {
      const revision = await parts.payments.revision(sessionId); // read before the fetch
      const observedAt = now();
      const fetchedSession = await sessions.retrieve(sessionId);
      const refused = modeRefusal(fetchedSession.livemode, mode);
      if (refused !== undefined) {
        return refused === 'live_object' ? 'live_mode_refused' : 'mode_mismatch';
      }
      if (fetchedSession.id !== sessionId || fetchedSession.customer !== customer) {
        return 'session_not_found';
      }
      if (fetchedSession.metadata?.['firebaseUid'] !== uid) return 'session_not_found';
      const state = noCostStateOf(fetchedSession, uid, observedAt);
      if (state === undefined) return 'not_synced';
      if (await isErased(options.sync.erased, uid)) return 'user_erased';
      const written = await parts.payments.apply(sessionId, state, revision);
      return written === 'conflict' ? written : undefined;
    };
    const problem = await retryOnConflict(attempt);
    if (problem !== undefined) return refuse(problem);
    if (await isErased(options.sync.erased, uid)) return refuse('user_erased');
    say({ code: 'session_confirmed' });
    return { ok: true, paymentId: sessionId };
  };

  return async (request) => {
    const uid: unknown = request.uid;
    if (!isUserId(uid)) return refuse('unauthenticated');
    const { sessionId } = request;
    if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) {
      return refuse('invalid_request');
    }
    let heldSubscription: string | undefined;
    let heldCustomer: string | undefined;
    try {
      if (await isErased(options.sync.erased, uid)) return refuse('user_erased');
      const customer = await options.customers.get(uid);
      if (customer === undefined) return refuse('session_not_found');

      const session = await options.stripe.checkout.sessions.retrieve(sessionId);
      // who owns it comes first, so that nothing about another user's session is told
      if (session.id !== sessionId || session.customer !== customer) {
        return refuse('session_not_found');
      }
      const refused = answerRefusal(session.livemode, mode);
      if (refused !== undefined) return refuse(refused);
      if (session.status !== 'complete') return refuse('session_not_complete');
      if (session.mode === 'payment' && options.payments !== undefined) {
        return await confirmPayment(
          options.payments,
          uid,
          session.payment_intent,
          sessionId,
          customer,
        );
      }
      const subscriptionId = session.mode === 'subscription' ? session.subscription : undefined;
      if (typeof subscriptionId !== 'string' || !SUBSCRIPTION_ID.test(subscriptionId)) {
        return refuse('not_a_subscription');
      }

      heldSubscription = subscriptionId;
      heldCustomer = customer;
      const code = await syncSubscription(options.sync, subscriptionId);
      if (code === 'live_refused') return refuse('live_mode_refused');
      if (code === 'mode_mismatch') return refuse('mode_mismatch');
      if (code === 'user_erased' || (await isErased(options.sync.erased, uid))) {
        return refuse('user_erased');
      }
      if (code !== 'written' && code !== 'skipped_terminal') return refuse('not_synced');
      say({ code: 'session_confirmed' });
      return { ok: true, subscriptionId };
    } catch (error) {
      if (error instanceof WriteConflictError && heldSubscription !== undefined) {
        // Every try found the record changed: the writer that won, usually the webhook, has stored it. It is confirmed only when it is stored for this
        // user and this customer. The stored record is read once.
        const confirmed = await storedForUser(options, heldSubscription, uid, heldCustomer);
        if (confirmed === 'erased') return refuse('user_erased');
        if (confirmed === 'yes') {
          say({ code: 'session_confirmed' });
          return { ok: true, subscriptionId: heldSubscription };
        }
      }
      if (isMissing(error)) return refuse('session_not_found', error);
      return refuse(isRejectedByStripe(error) ? 'upstream_rejected' : 'upstream_error', error);
    }
  };
}
