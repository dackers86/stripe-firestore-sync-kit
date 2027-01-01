import type {
  SubscriptionStore,
  SubscriptionWritten,
  UserSubscription,
} from '../subscriptions/types.js';
import type { ClaimsAuth } from './types.js';

export interface ClaimsLogEntry {
  /** `claims_too_large`, `user_not_found` or `subscriptions_truncated`. */
  readonly code: string;
  /** With `claims_too_large`: how many bytes the claims would be over the 1000 byte limit. Remove at least this much from the user's other claims. */
  readonly overByBytes?: number;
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

/** What one run of the claim steps for a user did. */
export type UserClaimsOutcome =
  'written' | 'unchanged' | 'user_not_found' | 'claims_too_large' | 'subscriptions_truncated';

export interface UserClaimsRefreshResult {
  /**
   * `written`: the claims were changed. `unchanged`: they already matched and nothing was written. `user_not_found`: Auth does not have the user. `claims_too_large`: the
   * adding the claim would put the result over 1000 bytes, so nothing was written and the old claim stays; a write that only removes claims is never refused for size. `subscriptions_truncated`: the user has more stored subscriptions than the largest read, so nothing was changed.
   */
  readonly outcome: UserClaimsOutcome;
  /** True when the old claim named by `oldClaimName` was present and a write removed it. */
  readonly removedOldClaim: boolean;
  /** Only with `claims_too_large`: how many bytes over 1000 the claims would be, so at least this much must be removed from the user's other claims for the change to fit. */
  readonly overByBytes?: number;
}

/** The steps of the claims hook for one user id, shared by the hook and by `createUserClaimsRefresh`. */
function claimsRunner(
  config: ClaimsConfig,
  log: (entry: ClaimsLogEntry) => void,
  oldClaimName: string | undefined,
) {
  /** The claim for the user now, or UNKNOWN when the stored subscriptions cannot be trusted to be all of them. */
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

  /** Writes the claims when they differ. */
  const apply = async (
    uid: string,
    wanted: string | true | undefined,
  ): Promise<UserClaimsRefreshResult> => {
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
        return { outcome: 'user_not_found', removedOldClaim: false };
      }
      throw error;
    }
    const own = (key: string) => Object.hasOwn(current, key);
    const hasOld = oldClaimName !== undefined && own(oldClaimName);
    const present = own(config.claimName) ? current[config.claimName] : undefined;
    if (present === wanted && !hasOld) {
      return { outcome: 'unchanged', removedOldClaim: false };
    }
    const others = Object.entries(current).filter(
      ([key]) => key !== config.claimName && key !== oldClaimName,
    );
    const next: Record<string, unknown> = Object.fromEntries(
      wanted === undefined ? others : [...others, [config.claimName, wanted]],
    );
    // A write that only removes claims is never refused for size: the claims after it are smaller than before, and a paid claim must not outlive its subscription.
    const size = Buffer.byteLength(JSON.stringify(next), 'utf8');
    if (wanted !== undefined && size > MAX_CLAIMS_BYTES) {
      const overByBytes = size - MAX_CLAIMS_BYTES;
      log({ code: 'claims_too_large', overByBytes });
      return { outcome: 'claims_too_large', removedOldClaim: false, overByBytes };
    }
    await config.auth.setCustomUserClaims(uid, Object.keys(next).length === 0 ? null : next);
    return { outcome: 'written', removedOldClaim: hasOld };
  };

  return async (uid: string): Promise<UserClaimsRefreshResult> => {
    let wanted = await wantedFor(uid);
    if (wanted === UNKNOWN) return { outcome: 'subscriptions_truncated', removedOldClaim: false };
    let result: UserClaimsRefreshResult = { outcome: 'unchanged', removedOldClaim: false };
    for (let pass = 0; pass < MAX_PASSES && wanted !== UNKNOWN; pass += 1) {
      const applied = await apply(uid, wanted);
      if (applied.outcome === 'user_not_found') return applied;
      const outcome =
        result.outcome === 'written' || applied.outcome === 'written' ? 'written' : applied.outcome;
      result = {
        outcome,
        removedOldClaim: result.removedOldClaim || applied.removedOldClaim,
        ...(outcome === 'claims_too_large' && applied.overByBytes !== undefined
          ? { overByBytes: applied.overByBytes }
          : {}),
      };
      const again = await wantedFor(uid);
      if (again === wanted) return result;
      wanted = again;
    }
    return result;
  };
}

/**
 * An optional hook for the subscription sync (`afterWrite`): after the sync has stored a subscription's state, it works out one custom claim for the
 * user from ALL of the user's stored subscriptions (100 are read first, and a user with more gets one read of up to 10,000) and sets it: `true` or a plan name while at least one of them has an entitled
 * status, and removed when none has. A subscription that is incomplete, expired or cancelled therefore never removes an entitlement that another
 * subscription grants, and the result does not depend on the order of the events. It runs only when the sync stored the state, so a stale event that
 * the sync skipped never touches a claim. Claims are read, changed in the one key this hook owns, and written back whole, because Firebase replaces
 * all claims on a write; nothing is written when the claims already match, and nothing when a claim to add would make the result exceed 1000 bytes (logged as
 * `claims_too_large`; the claim the user has stays as it was, and a write that only removes claims is never refused for size). After a write the claim is worked out again, up to three times, so that a subscription stored by a write that ran at the same time
 * is not missed. A user with more than 10,000 stored subscriptions is left unchanged (logged as `subscriptions_truncated`). A user that does not exist in
 * Auth is logged as `user_not_found`. Any other failure throws, so the webhook answers 500 and Stripe delivers the event again.
 * Claims reach the client when its ID token is next refreshed.
 */
export function createSubscriptionClaims(
  input: ClaimsConfigInput,
): (subscription: SubscriptionWritten) => Promise<void> {
  const config = defineClaimsConfig(input);
  const run = claimsRunner(config, input.log ?? (() => undefined), undefined);
  return async (subscription) => {
    await run(subscription.uid);
  };
}

export interface UserClaimsRefreshInput extends ClaimsConfigInput {
  /**
   * A claim name that an earlier configuration used. A run removes it from the user's claims, whatever else it does. Validated like `claimName`: it must also differ from
   * `claimName`. Absent: no other claim is touched.
   */
  readonly oldClaimName?: string;
}

/**
 * Works out the claim for ONE user id from the user's stored subscriptions and sets it, with the steps of the claims hook and no subscription write. Give it the same
 * configuration as the hook (`claimName`, `activeStatuses`, `plans`, `pausedCollection`), so that both give the same claim. Use it for each user after the hook is added
 * to a project that already has subscribers, or after one of those options was changed. The other claims are kept, nothing is written when the claims already match,
 * and nothing when the result would exceed 1000 bytes. With `oldClaimName` the same write removes that claim. The result says what happened, so that a loop over users can count it.
 * It reads only the stored subscriptions: a user with none stored loses any value under `claimName`, so load existing subscriptions first.
 * A user whose subscriptions cannot all be read (more than 10,000) is left unchanged and reported as `subscriptions_truncated`. A failed read or write throws; nothing is
 * changed by a failed read. A user id that is not a non-empty string throws a TypeError.
 */
export function createUserClaimsRefresh(
  input: UserClaimsRefreshInput,
): (uid: string) => Promise<UserClaimsRefreshResult> {
  const config = defineClaimsConfig(input);
  const oldClaimName = input.oldClaimName as unknown;
  if (oldClaimName !== undefined) {
    if (
      typeof oldClaimName !== 'string' ||
      !CLAIM_NAME.test(oldClaimName) ||
      RESERVED.has(oldClaimName)
    ) {
      throw new TypeError('oldClaimName is not a usable claim name');
    }
    if (oldClaimName === config.claimName) {
      throw new TypeError('oldClaimName must differ from claimName');
    }
  }
  const run = claimsRunner(config, input.log ?? (() => undefined), oldClaimName);
  return (uid) => {
    if (typeof uid !== 'string' || uid === '') {
      return Promise.reject(new TypeError('uid must be a non-empty string'));
    }
    return run(uid);
  };
}
