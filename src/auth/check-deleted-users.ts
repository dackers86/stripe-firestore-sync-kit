import type { ListableCustomerStore, RemovableCustomerStore } from '../checkout/types.js';
import type { BillingStripeClient } from '../erasure/types.js';
import { isUserId } from '../user-id.js';
import { createCustomerOnUserDeleted } from './customer-on-user-deleted.js';

/** The part of the Firebase Admin `Auth` that the check reads: `getAuth().getUsers`, which takes up to 100 user ids. */
export interface AuthUserLookup {
  getUsers(identifiers: { uid: string }[]): Promise<{
    readonly users: readonly { readonly uid: string }[];
    /** The identifiers Auth has no user for. Only an entry that names a `uid` counts as "gone". */
    readonly notFound: readonly unknown[];
  }>;
}

/** A fixed code, never an id: `user_gone`, `billing_ended`, `billing_end_failed` or `batch_unchecked`. */
export interface CheckDeletedUsersLogEntry {
  readonly code: 'user_gone' | 'billing_ended' | 'billing_end_failed' | 'batch_unchecked';
}

export interface CheckDeletedUsersOptions {
  /** The customer mappings to read; the store the checkout function uses. */
  readonly store: RemovableCustomerStore & ListableCustomerStore;
  /**
   * Firebase Auth, for example `getAuth()` from `firebase-admin/auth`. A project-level `getAuth()` does not see the users of an Identity Platform tenant, so with
   * tenants every tenant user looks gone. Pass a lookup of your own that asks the project and then each tenant (`getAuth().tenantManager().authForTenant(id)`).
   */
  readonly auth: AuthUserLookup;
  /**
   * Off by default: the check only reports. When true, billing is ended and the mapping removed for each user that Auth says is gone, with the same step as
   * the user-deleted handler (`createCustomerOnUserDeleted`): open Checkout Sessions are expired and subscription schedules and subscriptions canceled at once,
   * with no final invoice and no proration; this cannot be undone. Needs `stripe`.
   */
  readonly endBilling?: boolean;
  /** Needed when `endBilling` is true: see `createErasureStripeClient`. */
  readonly stripe?: BillingStripeClient;
  /** How long one Auth lookup may take, in milliseconds (1 to 300000, default 30000). A lookup that takes longer is unchecked. */
  readonly timeoutMs?: number;
  readonly log?: (entry: CheckDeletedUsersLogEntry) => void;
}

/** What one run found. The user ids are for trusted server code only: do not put them in a log. */
export interface DeletedUsersReport {
  /** Mappings whose user Auth answered for (the user exists, or Auth says it is gone). */
  readonly checked: number;
  /** User ids that Auth says no longer exist, whose mapping was found. With `endBilling` false nothing was ended for them. */
  readonly gone: readonly string[];
  /** Mappings whose user could not be checked: an Auth error, a timeout, an answer that did not name the user, or a user id that is not valid. Nothing is ended for them. */
  readonly unchecked: number;
  /** Gone users whose billing was ended and whose mapping was removed (`endBilling` true only). */
  readonly ended: number;
  /** Gone users for which ending billing failed, so the mapping stays and a later run tries again. */
  readonly failed: number;
}

const BATCH = 100;

function timeoutOf(value: number | undefined): number {
  const ms = value ?? 30_000;
  if (!Number.isInteger(ms) || ms < 1 || ms > 300_000)
    throw new RangeError('timeoutMs must be a whole number from 1 to 300000');
  return ms;
}

/** Races the lookup against the time limit; the timer never outlives the call. */
async function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error('lookup timed out'));
    }, ms);
  });
  try {
    return await Promise.race([work, limit]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Finds the customer mappings of users that no longer exist in Firebase Auth, for trusted server code (a scheduled function or a script). An Auth user-deleted event
 * that was dropped (no retry, a fault longer than the retry window) and a bulk `deleteUsers` (which fires no event) leave the mapping and the Stripe subscriptions
 * behind, so the deleted user goes on being billed. The check reads the mappings, asks Auth for the user ids 100 at a time and reports the ones Auth says are gone.
 * By default it only reports. With `endBilling: true` it also ends billing and removes the mapping for those users, and only for those.
 *
 * Only an explicit "not found" for the user id counts as gone. An Auth error, a timeout, an answer that does not name the user, or an answer that names it both ways
 * leaves the user unchecked, and nothing is ended for it. A run that is repeated finds the same users again until their mappings are removed.
 */
export function createDeletedUsersCheck(
  options: CheckDeletedUsersOptions,
): () => Promise<DeletedUsersReport> {
  const store = options.store as
    Partial<RemovableCustomerStore & ListableCustomerStore> | undefined;
  if (typeof store?.listMappings !== 'function')
    throw new TypeError('store must provide listMappings');
  if (typeof (options.auth as Partial<AuthUserLookup> | undefined)?.getUsers !== 'function')
    throw new TypeError('auth must provide getUsers');
  if (options.endBilling !== undefined && typeof options.endBilling !== 'boolean')
    throw new TypeError('endBilling must be true or false');
  const ms = timeoutOf(options.timeoutMs);
  const say = (entry: CheckDeletedUsersLogEntry): void => {
    try {
      options.log?.(entry);
    } catch {
      /* a failing logger never changes an outcome */
    }
  };
  // The same step as the user-deleted handler; it also checks the store and the Stripe client at once, so a missing client fails here and not mid-run.
  const end =
    options.endBilling === true
      ? createCustomerOnUserDeleted({
          store: options.store,
          ...(options.stripe === undefined ? {} : { stripe: options.stripe }),
        })
      : undefined;
  const list = options.store.listMappings.bind(options.store);

  return async () => {
    const gone: string[] = [];
    const tally = { checked: 0, unchecked: 0, ended: 0, failed: 0 };
    const check = async (uids: readonly string[]): Promise<void> => {
      const valid = uids.filter((uid) => isUserId(uid));
      tally.unchecked += uids.length - valid.length;
      if (valid.length === 0) return;
      let answer: Awaited<ReturnType<AuthUserLookup['getUsers']>>;
      try {
        answer = await within(
          Promise.resolve().then(() => options.auth.getUsers(valid.map((uid) => ({ uid })))),
          ms,
        );
      } catch {
        tally.unchecked += valid.length;
        say({ code: 'batch_unchecked' });
        return;
      }
      const found = new Set<unknown>();
      const missing = new Set<unknown>();
      if (Array.isArray(answer.users))
        for (const u of answer.users as readonly ({ uid?: unknown } | null)[]) found.add(u?.uid);
      if (Array.isArray(answer.notFound))
        for (const n of answer.notFound) missing.add((n as { uid?: unknown } | null)?.uid);
      for (const uid of valid) {
        if (found.has(uid) && !missing.has(uid)) tally.checked += 1;
        else if (missing.has(uid) && !found.has(uid)) {
          tally.checked += 1;
          gone.push(uid);
          say({ code: 'user_gone' });
        } else tally.unchecked += 1;
      }
    };
    let batch: string[] = [];
    for await (const mapping of list()) {
      batch.push(mapping.uid);
      if (batch.length === BATCH) {
        await check(batch);
        batch = [];
      }
    }
    await check(batch);
    if (end !== undefined) {
      for (const uid of gone) {
        try {
          await end({ data: { uid } });
          tally.ended += 1;
          say({ code: 'billing_ended' });
        } catch {
          tally.failed += 1;
          say({ code: 'billing_end_failed' });
        }
      }
    }
    return { ...tally, gone: gone.sort() };
  };
}
