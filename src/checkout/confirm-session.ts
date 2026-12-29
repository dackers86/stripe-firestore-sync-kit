import { assertErasedChoice, isErased } from '../erasure/is-erased.js';
import { answerRefusal, clientMode } from '../mode.js';
import type { SessionStripeClient } from '../payments/types.js';
import { WriteConflictError } from '../retry-on-conflict.js';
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
}

/** What the caller supplies. `uid` is the verified id from the auth context, never from the request data. */
export interface ConfirmCheckoutRequest {
  readonly uid: string | undefined;
  readonly sessionId?: unknown;
}

const SESSION_ID = /^cs_[A-Za-z0-9_]{1,200}$/;
const SUBSCRIPTION_ID = /^sub_[A-Za-z0-9_]{1,200}$/;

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
  options: ConfirmCheckoutOptions,
): (request: ConfirmCheckoutRequest) => Promise<ConfirmCheckoutResult> {
  assertParts(options);
  const mode = clientMode(options.stripe);

  const say = (entry: ConfirmCheckoutLogEntry): void => {
    try {
      options.log?.(entry);
    } catch {
      /* a failing logger never changes an answer */
    }
  };
  const refuse = (code: ConfirmCheckoutErrorCode, error?: unknown): ConfirmCheckoutResult => {
    say({ code, ...(error === undefined ? {} : faultEntry(error)) });
    return { ok: false, code };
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
