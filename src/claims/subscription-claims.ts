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
