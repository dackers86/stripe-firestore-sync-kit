import type {
  SubscriptionStore,
  SubscriptionWritten,
  UserSubscription,
} from '../subscriptions/types.js';
import type { ClaimsAuth } from './types.js';

export interface ClaimsLogEntry {
  /** `claims_too_large`, `user_not_found` or `subscriptions_truncated`. */
  readonly code: string;
}

export interface ClaimsConfigInput {
  /** The Firebase Auth the claims are set on (the `Auth` of `firebase-admin` fits). */
  readonly auth: ClaimsAuth;
  /** The subscription store the sync writes to. The claim is worked out from all of the user's stored subscriptions that it lists. */
  readonly subscriptions: Pick<SubscriptionStore, 'listForUser'>;
  /** The claim this hook owns. Lower case letters, digits and underscores, starting with a letter, at most 32. Default `subscription`. */
  readonly claimName?: string;
  /** Stripe statuses that count as entitled. Default `active` and `trialing`. */
  readonly activeStatuses?: readonly string[];
  /**
   * What a subscription with paused payment collection (`pause_collection`) counts as. Stripe keeps its status as it was, for example `active`, so by default
   * (`entitled`) it keeps the claim. With `not_entitled` it does not count, and a user whose every entitled subscription is paused has no claim. Default `entitled`.
   */
  readonly pausedCollection?: 'entitled' | 'not_entitled';
  /** Price id to plan name. When a price matches, the claim holds the plan name instead of `true`. */
  readonly plans?: Readonly<Record<string, string>>;
  readonly log?: (entry: ClaimsLogEntry) => void;
}

export interface ClaimsConfig {
  readonly auth: ClaimsAuth;
  readonly subscriptions: Pick<SubscriptionStore, 'listForUser'>;
  readonly claimName: string;
  readonly activeStatuses: readonly string[];
  readonly pausedCollection: 'entitled' | 'not_entitled';
  readonly plans: Readonly<Record<string, string>>;
}

/** The most stored subscriptions of one user that the hook reads first. A user with more gets one larger read. */
export const MAX_USER_SUBSCRIPTIONS = 100;

/** The most stored subscriptions of one user that the larger read covers. A user with more is left unchanged and logged as `subscriptions_truncated`. */
const MAX_USER_SUBSCRIPTIONS_LARGE = 10_000;

/** Marks a user whose stored subscriptions cannot all be read. */
const UNKNOWN = Symbol('unknown');

/** The most times the hook works the claim out again after writing it, to catch a subscription that another write stored in between. */
const MAX_PASSES = 3;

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
  const subscriptions = input.subscriptions as Partial<SubscriptionStore> | undefined;
  if (typeof subscriptions?.listForUser !== 'function') {
    throw new TypeError('subscriptions must provide listForUser');
  }
  const claimName = input.claimName ?? 'subscription';
  if (!CLAIM_NAME.test(claimName) || RESERVED.has(claimName)) {
    throw new TypeError('claimName is not a usable claim name');
  }
  const activeStatuses = input.activeStatuses ?? ['active', 'trialing'];
  if (activeStatuses.length === 0 || activeStatuses.some((s) => !/^[a-z_]{1,30}$/.test(s))) {
    throw new TypeError('activeStatuses must be a list of Stripe status words');
  }
  const pausedCollection: unknown = input.pausedCollection ?? 'entitled';
  if (pausedCollection !== 'entitled' && pausedCollection !== 'not_entitled') {
    throw new TypeError("pausedCollection must be 'entitled' or 'not_entitled'");
  }
  const plans = input.plans ?? {};
  for (const [price, plan] of Object.entries(plans)) {
    if (!/^price_[A-Za-z0-9_]{1,200}$/.test(price) || !PLAN_NAME.test(plan)) {
      throw new TypeError('plans must map price ids to short plan names');
    }
  }
  return {
    auth: input.auth,
    subscriptions: input.subscriptions,
    claimName,
    activeStatuses,
    pausedCollection,
    plans,
  };
}

/**
 * What the claim should be for a user's stored subscriptions: undefined when none is entitled, else the plan name of the most recently created entitled
 * subscription whose prices map to a plan (a tie on the creation time goes to the higher subscription id), else `true`. The result does not depend on the
 * order of the list, so it does not depend on the order in which events arrived. With `pausedCollection: 'not_entitled'` a subscription whose payment
 * collection is paused does not count, whatever its status.
 */
export function entitlementFor(
  config: Pick<ClaimsConfig, 'activeStatuses' | 'plans'> &
    Partial<Pick<ClaimsConfig, 'pausedCollection'>>,
  subscriptions: readonly UserSubscription[],
): string | true | undefined {
  const entitled = subscriptions
    .filter(
      (s) =>
        config.activeStatuses.includes(s.status) &&
        !(config.pausedCollection === 'not_entitled' && s.paused === true),
    )
    .sort((a, b) => b.createdMs - a.createdMs || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  if (entitled.length === 0) return undefined;
  for (const subscription of entitled) {
    const plan = subscription.priceIds
      .map((price) => config.plans[price])
      .find((name) => name !== undefined);
    if (plan !== undefined) return plan;
  }
  return true;
}

/**
 * An optional hook for the subscription sync (`afterWrite`): after the sync has stored a subscription's state, it works out one custom claim for the
 * user from ALL of the user's stored subscriptions (100 are read first, and a user with more gets one read of up to 10,000) and sets it: `true` or a plan name while at least one of them has an entitled
 * status, and removed when none has. A subscription that is incomplete, expired or cancelled therefore never removes an entitlement that another
 * subscription grants, and the result does not depend on the order of the events. It runs only when the sync stored the state, so a stale event that
 * the sync skipped never touches a claim. Claims are read, changed in the one key this hook owns, and written back whole, because Firebase replaces
 * all claims on a write; nothing is written when the claims already match, and nothing when the result would exceed 1000 bytes (logged as
 * `claims_too_large`). After a write the claim is worked out again, up to three times, so that a subscription stored by a write that ran at the same time
 * is not missed. A user with more than 10,000 stored subscriptions is left unchanged (logged as `subscriptions_truncated`). A user that does not exist in
 * Auth is logged as `user_not_found`. Any other failure throws, so the webhook answers 500 and Stripe delivers the event again.
 * Claims reach the client when its ID token is next refreshed.
 */
export function createSubscriptionClaims(
  input: ClaimsConfigInput,
): (subscription: SubscriptionWritten) => Promise<void> {
  const config = defineClaimsConfig(input);
  const log = input.log ?? (() => undefined);

  /** The claim for the user now, or 'unknown' when the stored subscriptions cannot be trusted to be all of them. */
  const wantedFor = async (uid: string): Promise<string | true | undefined | typeof UNKNOWN> => {
    let { subscriptions, truncated } = await config.subscriptions.listForUser(
      uid,
      MAX_USER_SUBSCRIPTIONS,
    );
    if (truncated) {
      ({ subscriptions, truncated } = await config.subscriptions.listForUser(
        uid,
        MAX_USER_SUBSCRIPTIONS_LARGE,
      ));
    }
    if (truncated) {
      log({ code: 'subscriptions_truncated' });
      return UNKNOWN;
    }
    return entitlementFor(config, subscriptions);
  };

  /** Writes the claim when it differs. Resolves false when the user does not exist in Auth. */
  const apply = async (uid: string, wanted: string | true | undefined): Promise<boolean> => {
    let current: Readonly<Record<string, unknown>>;
    try {
      current = (await config.auth.getUser(uid)).customClaims ?? {};
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        (error as { code?: unknown }).code === 'auth/user-not-found'
      ) {
        log({ code: 'user_not_found' });
        return false;
      }
      throw error;
    }
    if (current[config.claimName] === wanted) return true;
    const others = Object.entries(current).filter(([key]) => key !== config.claimName);
    const next: Record<string, unknown> = Object.fromEntries(
      wanted === undefined ? others : [...others, [config.claimName, wanted]],
    );
    if (Buffer.byteLength(JSON.stringify(next), 'utf8') > MAX_CLAIMS_BYTES) {
      log({ code: 'claims_too_large' });
      return true;
    }
    await config.auth.setCustomUserClaims(uid, Object.keys(next).length === 0 ? null : next);
    return true;
  };

  return async (subscription) => {
    const uid = subscription.uid;
    let wanted = await wantedFor(uid);
    for (let pass = 0; pass < MAX_PASSES && wanted !== UNKNOWN; pass += 1) {
      if (!(await apply(uid, wanted))) return;
      const again = await wantedFor(uid);
      if (again === wanted) return;
      wanted = again;
    }
  };
}
