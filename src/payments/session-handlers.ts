import type { EventHandler, WebhookEvent } from '../webhook/handler.js';
import type { SessionState, SessionStore, SessionStripeClient } from './types.js';
import { isUserId } from '../user-id.js';
import type { ErasedUserStore } from '../erasure/erased-types.js';
import { isErased } from '../erasure/is-erased.js';

export interface SessionHandlersInput {
  readonly stripe: SessionStripeClient;
  readonly sessions: SessionStore;
  /** The clock, in milliseconds since the epoch. Tests replace it. */
  readonly now?: () => number;
  /**
   * Optional. The store that erasure writes to (see `createUserErasure`): an event for a user it names is skipped as `user_erased` and writes nothing, so a late
   * event cannot bring back the records of an erased user. Without it every event is handled as before.
   */
  readonly erased?: ErasedUserStore;
}

const SESSION_ID = /^cs_[A-Za-z0-9_]{1,200}$/;

function objectId(event: WebhookEvent): unknown {
  const data = event.data;
  if (typeof data !== 'object' || data === null) return undefined;
  const object = (data as { object?: unknown }).object;
  return typeof object === 'object' && object !== null
    ? (object as { id?: unknown }).id
    : undefined;
}

/**
 * The handler for an expired Checkout Session, to be passed as `handlers` to the webhook handler: `checkout.session.expired`.
 *
 * The event only says which session expired. The handler fetches the session from Stripe again and records it only when Stripe says its
 * status is `expired`, never because the event body says so. The record holds the id (the document id), the mode, the user id, and
 * the times the session was created and expired; no email, address, link or event body. A session with no user id in its metadata, an
 * object that is not test mode and one that is not the session the event named are skipped with a code and nothing is written.
 * This event is not shared with another handler, so the registry can be passed on its own or through `composeHandlers`.
 */
export function createSessionHandlers(input: SessionHandlersInput): Record<string, EventHandler> {
  const client = input.stripe as { checkout?: { sessions?: { retrieve?: unknown } } } | undefined;
  if (typeof client?.checkout?.sessions?.retrieve !== 'function') {
    throw new TypeError('stripe must provide checkout.sessions.retrieve');
  }
  if (typeof (input.sessions as Partial<SessionStore> | undefined)?.apply !== 'function') {
    throw new TypeError('sessions must provide apply');
  }
  const now = input.now ?? Date.now;

  const onExpired: EventHandler = async (event) => {
    const id = objectId(event);
    if (typeof id !== 'string' || !SESSION_ID.test(id)) return { skipped: 'no_session_id' };
    const observedAt = now(); // taken before the fetch: a later fetch always carries a later time
    const session = await input.stripe.checkout.sessions.retrieve(id);
    if (session.livemode) return { skipped: 'live_object' };
    if (session.id !== id) return { skipped: 'object_mismatch' };
    if (session.status !== 'expired') return { skipped: 'not_expired' };
    const uid = (session.metadata as Partial<Record<string, string>> | null | undefined)?.[
      'firebaseUid'
    ];
    if (!isUserId(uid)) return { skipped: 'no_user_id' };
    if (await isErased(input.erased, uid)) return { skipped: 'user_erased' };
    const state: SessionState = {
      status: 'expired',
      mode: session.mode,
      firebaseUid: uid,
      created: session.created,
      expiresAt: session.expires_at,
      observedAt,
    };
    await input.sessions.apply(id, state);
    return undefined;
  };
  return { 'checkout.session.expired': onExpired };
}
