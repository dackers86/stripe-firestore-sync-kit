import { checkedUrls, isMissingCustomer } from '../checkout/create-session.js';
import type { PortalCustomerStore, PortalStripeClient } from './types.js';
import { answerRefusal, clientMode } from '../mode.js';
import type { ErasedUserStore } from '../erasure/erased-types.js';
import { assertErasedStore, isErased } from '../erasure/is-erased.js';
import { isUserId } from '../user-id.js';
import { faultEntry, isRejectedByStripe } from '../stripe-fault.js';

/** Fixed answers. A refusal carries one of these codes and nothing else: no message, no value from the request. */
export type PortalErrorCode =
  | 'unauthenticated'
  /** The user was erased: the sign-in token is older than the erasure. */
  | 'user_erased'
  | 'invalid_request'
  | 'url_not_allowed'
  | 'no_customer'
  | 'upstream_error'
  /** Stripe refused the call in a way that trying again cannot fix: a revoked key, a key without the permission, or a missing portal configuration. */
  | 'upstream_rejected'
  | 'live_mode_refused'
  | 'mode_mismatch';

export type PortalResult =
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly code: PortalErrorCode };

/** A log line: a fixed code. Never a user id, customer, url or message. */
export interface PortalLogEntry {
  readonly code: PortalErrorCode | 'session_created';
  /** For a failed Stripe call: the class of the error (for example `StripePermissionError`), never its message. */
  readonly errorClass?: string;
  /** For a failed Stripe call: the code Stripe gave, when it is a short plain token. */
  readonly errorCode?: string;
}

export interface PortalConfigInput {
  readonly stripe: PortalStripeClient;
  /** Read only. A user without a mapped customer is refused with `no_customer`; this function never creates one. */
  readonly store: PortalCustomerStore;
  /** Where the portal may send a customer back to. The first entry is the default. Exact matches only. */
  readonly returnUrls: readonly string[];
  /**
   * Optional. The id of the portal configuration to use (`bpc_...`). It is read from this config only, never from the request. Without it Stripe
   * uses the default configuration; the Stripe Dashboard supports creating and updating it.
   */
  readonly configuration?: string;
  /**
   * Optional. The erased-user store the erasure writes to. A user it marks is refused with `user_erased`, before anything is made and again before
   * anything is handed out, so a sign-in token issued before the erasure cannot open the portal. Without it nobody is refused for this.
   */
  readonly erased?: ErasedUserStore | false;
  readonly log?: (entry: PortalLogEntry) => void;
}

export type PortalConfig = PortalConfigInput;

/**
 * What the caller supplies. `uid` is the id of the signed-in user as the platform verified it (for a callable function, the auth context): it is
 * never read from the request data. The return url is a choice from the allowlist.
 */
export interface PortalRequest {
  readonly uid: string | undefined;
  readonly returnUrl?: unknown;
}

const CONFIGURATION = /^bpc_[A-Za-z0-9_]{1,200}$/;

/** Checks the config and copies the allowlist, so editing the list passed in later cannot widen it. */
export function definePortalConfig(input: PortalConfigInput): PortalConfig {
  const stripe = input.stripe as Partial<PortalStripeClient> | undefined;
  if (typeof stripe?.billingPortal?.sessions.create !== 'function') {
    throw new TypeError('stripe must provide billingPortal.sessions.create');
  }
  const store = input.store as Partial<PortalCustomerStore> | undefined;
  if (typeof store?.get !== 'function') throw new TypeError('store must provide get');
  const configuration: unknown = input.configuration;
  if (
    configuration !== undefined &&
    (typeof configuration !== 'string' || !CONFIGURATION.test(configuration))
  ) {
    throw new TypeError('configuration must be a portal configuration id (bpc_...)');
  }
  assertErasedStore(input.erased);
  return { ...input, returnUrls: checkedUrls(input.returnUrls, 'returnUrls') };
}

function isHostedPage(url: unknown): url is string {
  if (typeof url !== 'string') return false;
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Builds the portal function: for a signed-in user it creates a Stripe billing portal session for that user's own customer and returns only the
 * session url. The customer comes from the store, keyed by the verified user id, never from the request. The return url must be an exact entry of
 * the allowlist, and is checked before the store or Stripe is touched. A user without a customer is refused with `no_customer`: nothing is created.
 * The session url is short-lived (Stripe publishes no exact time; assume about 5 minutes), so a caller sends the user to it at once. Choose in the
 * Stripe Dashboard what the portal allows before use. The function does no rate limiting: the caller applies it, for example per user.
 */
export function createPortalSession(
  input: PortalConfigInput,
): (request: PortalRequest) => Promise<PortalResult> {
  const config = definePortalConfig(input);
  const stripeMode = clientMode(config.stripe);
  const returnUrls = new Set(config.returnUrls);

  const say = (entry: PortalLogEntry): void => {
    try {
      config.log?.(entry);
    } catch {
      /* a failing logger never changes an answer */
    }
  };
  const refuse = (code: PortalErrorCode, error?: unknown): PortalResult => {
    say({ code, ...(error === undefined ? {} : faultEntry(error)) });
    return { ok: false, code };
  };

  return async (request) => {
    const uid: unknown = request.uid;
    if (!isUserId(uid)) return refuse('unauthenticated');

    const { returnUrl } = request;
    if (returnUrl !== undefined && typeof returnUrl !== 'string') return refuse('invalid_request');
    const target = returnUrl ?? config.returnUrls[0];
    if (target === undefined) return refuse('invalid_request');
    if (!returnUrls.has(target)) return refuse('url_not_allowed'); // exact string match on purpose: stricter than comparing normalised urls

    let customer: string | undefined;
    try {
      if (await isErased(config.erased, uid)) return refuse('user_erased');
      customer = await config.store.get(uid);
    } catch (error) {
      return refuse('upstream_error', error);
    }
    if (customer === undefined) return refuse('no_customer');

    try {
      const session = await config.stripe.billingPortal.sessions.create({
        customer,
        return_url: target,
        ...(config.configuration === undefined ? {} : { configuration: config.configuration }),
      });
      const refused = answerRefusal((session as { livemode?: unknown }).livemode, stripeMode);
      if (refused !== undefined) return refuse(refused); // fail closed: only the exact mode of the key
      if (!isHostedPage(session.url)) return refuse('upstream_error');
      if (await isErased(config.erased, uid)) return refuse('user_erased'); // erased while this call ran: hand out nothing
      say({ code: 'session_created' });
      return { ok: true, url: session.url };
    } catch (error) {
      // A customer that Stripe confirms as deleted is no customer. A read that fails confirms nothing.
      const gone =
        isMissingCustomer(error) &&
        (await config.stripe.customers?.retrieve(customer).then(
          (found) => found.deleted,
          () => false,
        ));
      if (gone) return refuse('no_customer');
      return refuse(isRejectedByStripe(error) ? 'upstream_rejected' : 'upstream_error', error);
    }
  };
}
