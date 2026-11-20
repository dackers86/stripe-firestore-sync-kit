import type { SubscriptionWritten } from '../subscriptions/types.js';
import type { ClaimsAuth } from './types.js';

export interface ClaimsLogEntry {
  /** `claims_too_large` or `user_not_found`. */
  readonly code: string;
}

export interface ClaimsConfigInput {
  /** The Firebase Auth the claims are set on (the `Auth` of `firebase-admin` fits). */
  readonly auth: ClaimsAuth;
  /** The claim this hook owns. Lower case letters, digits and underscores, starting with a letter, at most 32. Default `subscription`. */
  readonly claimName?: string;
  /** Stripe statuses that count as entitled. Default `active` and `trialing`. */
  readonly activeStatuses?: readonly string[];
  /** Price id to plan name. When a price matches, the claim holds the plan name instead of `true`. */
  readonly plans?: Readonly<Record<string, string>>;
  readonly log?: (entry: ClaimsLogEntry) => void;
}

export interface ClaimsConfig {
  readonly auth: ClaimsAuth;
  readonly claimName: string;
  readonly activeStatuses: readonly string[];
  readonly plans: Readonly<Record<string, string>>;
}

/** The most bytes Firebase accepts for one user's custom claims. */
export const MAX_CLAIMS_BYTES = 1000;

const CLAIM_NAME = /^[a-z][a-z0-9_]{0,31}$/;
/** Names that OpenID Connect and Firebase reserve for tokens; a custom claim may not use them. */
const RESERVED = new Set([
  'acr',
  'amr',
  'at_hash',
  'aud',
  'auth_time',
  'azp',
  'cnf',
  'c_hash',
  'exp',
  'firebase',
  'iat',
  'iss',
  'jti',
  'nbf',
  'nonce',
  'sub',
]);
const PLAN_NAME = /^[A-Za-z0-9_.-]{1,40}$/;

/** Checks the config and fills the defaults. */
export function defineClaimsConfig(input: ClaimsConfigInput): ClaimsConfig {
  const auth = input.auth as Partial<ClaimsAuth> | undefined;
  if (typeof auth?.getUser !== 'function' || typeof auth.setCustomUserClaims !== 'function') {
    throw new TypeError('auth must provide getUser and setCustomUserClaims');
  }
  const claimName = input.claimName ?? 'subscription';
  if (!CLAIM_NAME.test(claimName) || RESERVED.has(claimName)) {
    throw new TypeError('claimName is not a usable claim name');
  }
  const activeStatuses = input.activeStatuses ?? ['active', 'trialing'];
  if (activeStatuses.length === 0 || activeStatuses.some((s) => !/^[a-z_]{1,30}$/.test(s))) {
    throw new TypeError('activeStatuses must be a list of Stripe status words');
  }
  const plans = input.plans ?? {};
  for (const [price, plan] of Object.entries(plans)) {
    if (!/^price_[A-Za-z0-9_]{1,200}$/.test(price) || !PLAN_NAME.test(plan)) {
      throw new TypeError('plans must map price ids to short plan names');
    }
  }
  return { auth: input.auth, claimName, activeStatuses, plans };
}

/**
 * An optional hook for the subscription sync (`afterWrite`): after the sync has stored a subscription's state, it sets one custom claim on the
 * user, `true` or a plan name while the subscription is entitled and removed when it is not. It runs only when the sync stored the state, so a
 * stale event that the sync skipped never touches a claim. Claims are read, changed in the one key this hook owns, and written back whole,
 * because Firebase replaces all claims on a write; nothing is written when the claims already match, and nothing when the result would exceed
 * 1000 bytes (logged as `claims_too_large`). A user that does not exist in Auth is logged as `user_not_found`. Any other failure throws, so the
 * webhook answers 500 and Stripe delivers the event again. One subscription per user is assumed: the claim follows the last stored subscription.
 * Claims reach the client when its ID token is next refreshed.
 */
export function createSubscriptionClaims(
  input: ClaimsConfigInput,
): (subscription: SubscriptionWritten) => Promise<void> {
  const config = defineClaimsConfig(input);
  const log = input.log ?? (() => undefined);
  return async (subscription) => {
    const wanted = config.activeStatuses.includes(subscription.status)
      ? (subscription.priceIds
          .map((price) => config.plans[price])
          .find((plan) => plan !== undefined) ?? true)
      : undefined;
    let current: Readonly<Record<string, unknown>>;
    try {
      current = (await config.auth.getUser(subscription.uid)).customClaims ?? {};
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        (error as { code?: unknown }).code === 'auth/user-not-found'
      ) {
        log({ code: 'user_not_found' });
        return;
      }
      throw error;
    }
    if (current[config.claimName] === wanted) return;
    const others = Object.entries(current).filter(([key]) => key !== config.claimName);
    const next: Record<string, unknown> = Object.fromEntries(
      wanted === undefined ? others : [...others, [config.claimName, wanted]],
    );
    if (Buffer.byteLength(JSON.stringify(next), 'utf8') > MAX_CLAIMS_BYTES) {
      log({ code: 'claims_too_large' });
      return;
    }
    await config.auth.setCustomUserClaims(
      subscription.uid,
      Object.keys(next).length === 0 ? null : next,
    );
  };
}
