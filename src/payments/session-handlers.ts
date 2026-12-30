import type { EventHandler, WebhookEvent } from '../webhook/handler.js';
import type { SessionState, SessionStore, SessionStripeClient } from './types.js';
import { isUserId } from '../user-id.js';
import { ownCustomerCheck, type CustomerMapping } from '../customers/own-customer.js';
import type { CustomerMetadata } from '../customers/extra-metadata.js';
import type { ErasedUserStore } from '../erasure/erased-types.js';
import { assertErasedChoice, isErased } from '../erasure/is-erased.js';
import type { TrialStore } from '../checkout/types.js';
import { clientMode, modeRefusal, withModeOnHandlers } from '../mode.js';
import { retryOnConflict } from '../retry-on-conflict.js';

export interface SessionHandlersInput {
  readonly stripe: SessionStripeClient;
  readonly sessions: SessionStore;
  /** The clock, in milliseconds since the epoch. Tests replace it. */
  readonly now?: () => number;
  /**
   * Required. The store that erasure writes to (see `createUserErasure`): an event for a user it names is skipped as `user_erased` and writes nothing, so a late
   * event cannot bring back the records of an erased user. Pass `false` only if no user is ever erased: events then write those records again.
   */
  readonly erased: ErasedUserStore | false;
  /**
   * Optional. The trial store of the checkout function. A session that claimed a trial and expired unused gives the claim back, so the user is offered the
   * trial again. The session says which price it claimed in its metadata (`trialPriceId`); a session without it, or an expired session of an erased user,
   * releases nothing. The claim is
   * given back after the session is recorded, once per delivery; a failing release makes the event fail, so Stripe delivers it again.
   */
  readonly trials?: TrialStore;
  /** Optional. The `priceGroups` of the checkout function: the claim of every price of the trial price's group is given back together. */
  readonly priceGroups?: Readonly<Record<string, readonly string[]>>;
  /**
   * Optional. The same `customerMetadata` the checkout functions and the subscription sync use, for two apps that share one Stripe account. When set, a
   * session is recorded, and its trial claim given back, only when its customer carries every one of these entries exactly; any other is skipped as
   * `not_own_customer`. The client must then provide `customers.retrieve` (`createSessionStripeClient` does).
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

import { groupTrial } from '../checkout/group-trials.js';
import { checkedPriceGroups, groupmates } from '../checkout/create-session.js';

const PRICE_ID = /^price_[A-Za-z0-9_]{1,200}$/;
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
 * object that is not in the mode of the client and one that is not the session the event named are skipped with a code and nothing is written.
 * This event is not shared with another handler, so the registry can be passed on its own or through `composeHandlers`.
 */
export function createSessionHandlers(input: SessionHandlersInput): Record<string, EventHandler> {
  const client = input.stripe as { checkout?: { sessions?: { retrieve?: unknown } } } | undefined;
  if (typeof client?.checkout?.sessions?.retrieve !== 'function') {
    throw new TypeError('stripe must provide checkout.sessions.retrieve');
  }
  const given = input.sessions as Partial<SessionStore> | undefined;
  if (typeof given?.revision !== 'function' || typeof given.apply !== 'function') {
    throw new TypeError('sessions must provide revision and apply');
  }
  const trials = input.trials as Partial<TrialStore> | undefined;
  if (trials !== undefined && typeof trials.releaseClaim !== 'function') {
    throw new TypeError('trials must provide releaseClaim');
  }
  assertErasedChoice(input.erased);
  const priceGroups = checkedPriceGroups(input.priceGroups);
  const isOwn = ownCustomerCheck(input.stripe, input.customerMetadata, input.customerMapping);
  const now = input.now ?? Date.now;
  const mode = clientMode(input.stripe);

  const onExpired: EventHandler = async (event) => {
    const id = objectId(event);
    if (typeof id !== 'string' || !SESSION_ID.test(id)) return { skipped: 'no_session_id' };
    let claim:
      | { readonly uid: string; readonly priceId: string; readonly claimId: string | undefined }
      | undefined;
    /** One attempt: the revision, then the fetch, then the write. */
    const syncOnce = async () => {
      const revision = await input.sessions.revision(id); // read before the fetch
      const observedAt = now();
      const session = await input.stripe.checkout.sessions.retrieve(id);
      const refused = modeRefusal(session.livemode, mode);
      if (refused !== undefined) return { skipped: refused };
      if (session.id !== id) return { skipped: 'object_mismatch' };
      if (session.status !== 'expired') return { skipped: 'not_expired' };
      const uid = (session.metadata as Partial<Record<string, string>> | null | undefined)?.[
        'firebaseUid'
      ];
      if (!isUserId(uid)) return { skipped: 'no_user_id' };
      if (isOwn !== undefined && !(await isOwn(session.customer)))
        return { skipped: 'not_own_customer' };
      if (await isErased(input.erased, uid)) return { skipped: 'user_erased' };
      const trialPrice = (session.metadata as Partial<Record<string, string>> | null | undefined)?.[
        'trialPriceId'
      ];
      const state: SessionState = {
        status: 'expired',
        mode: session.mode,
        firebaseUid: uid,
        created: session.created,
        expiresAt: session.expires_at,
        observedAt,
      };
      const written = await input.sessions.apply(id, state, revision);
      if (written === 'conflict') return written;
      if (typeof trialPrice === 'string' && PRICE_ID.test(trialPrice)) {
        const held = (session.metadata as Partial<Record<string, string>> | null | undefined)?.[
          'trialClaimId'
        ];
        claim = { uid, priceId: trialPrice, claimId: held === '' ? undefined : held };
      }
      return undefined;
    };
    const answer = await retryOnConflict(syncOnce);
    // Only after the write: a delivery that fails before it has given nothing back, so its repeat cannot free a claim made meanwhile.
    if (claim !== undefined) {
      if (input.trials !== undefined) {
        await groupTrial(
          input.trials,
          claim.uid,
          claim.priceId,
          groupmates(priceGroups, claim.priceId),
        ).release(claim.claimId);
      }
    }
    return answer;
  };
  return withModeOnHandlers(mode, { 'checkout.session.expired': onExpired });
}
