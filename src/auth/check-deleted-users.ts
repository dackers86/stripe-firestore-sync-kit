import type { ListableCustomerStore, RemovableCustomerStore } from '../checkout/types.js';
import type { BillingStripeClient } from '../erasure/types.js';
import { compareByBytes } from '../checkout/cursor-order.js';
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

/** A fixed code, never an id: `user_gone`, `billing_ended`, `billing_end_failed`, `erase_done`, `erase_failed` or `batch_unchecked`. */
export interface CheckDeletedUsersLogEntry {
  readonly code:
    | 'user_gone'
    | 'billing_ended'
    | 'billing_end_failed'
    | 'erase_done'
    | 'erase_failed'
    | 'batch_unchecked';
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
   * Off by default: the check only reports. To end billing, read a report first, check its `gone` list yourself, then pass the user ids you reviewed here. For
   * those users, and only if Auth still says they are gone at a second look just before ending, billing is ended and the mapping removed with the same step as the
   * user-deleted handler (`createCustomerOnUserDeleted`): open Checkout Sessions are expired and subscription schedules and subscriptions canceled at once, with
   * no final invoice and no proration; this cannot be undone. Needs `stripe`. Nothing is ended when no user was found alive or when more users are gone than `maxGone`.
   */
  readonly endBilling?: readonly string[];
  /**
   * Off by default. To erase deleted users from the check, read a report first, check its `gone` list yourself, then pass the ids you reviewed as `users` and your
   * erase function as `eraseUser`, for example the one from `createUserErasure`. It is called as `eraseUser({ data: { uid } })`, one user after another, only for a
   * reviewed user that Auth says is gone at both looks, and with the same guards as `endBilling`. What it removes, ends and deletes is what you built it to do,
   * and it cannot be undone. A call that rejects, or answers `skipped`, counts as `failed`. Not together with `endBilling`.
   * With a function built with `cancelSubscriptions: false` and without `deleteStripeCustomer`, a finished erasure removes the mapping while billing goes on, and
   * the check no longer lists that user. `endBilling` has no such setting.
   */
  readonly erase?: {
    readonly users: readonly string[];
    readonly eraseUser: (event: { readonly data: { readonly uid: string } }) => Promise<unknown>;
  };
  /**
   * The most users that may be gone in one run before nothing is ended or erased (a whole number from 1 to 10000, default 50). Auth set up for another project, or an empty
   * answer, makes every user look gone; a run with more gone users than this stops and reports `stopped: 'too_many_gone'`.
   */
  readonly maxGone?: number;
  /** Needed when `endBilling` is true: see `createErasureStripeClient`. */
  readonly stripe?: BillingStripeClient;
  /** How long one Auth lookup may take, in milliseconds (1 to 300000, default 30000). A lookup that takes longer is unchecked. */
  readonly timeoutMs?: number;
  readonly log?: (entry: CheckDeletedUsersLogEntry) => void;
}

/** Which part of the mappings one run covers; with neither field the run reads them all. */
export interface DeletedUsersRun {
  /** Read only the mappings that come after this cursor: the `next` of an earlier run, kept as it is (it belongs to the store: the Firestore store's is a document id, not a user id). */
  readonly startAfter?: string;
  /** Read at most this many mappings (a whole number from 1 to 10000000). A run that stops there returns `next`. */
  readonly maxMappings?: number;
}

/** What one run found. The user ids are for trusted server code only: do not put them in a log. */
export interface DeletedUsersReport {
  /** Mappings whose user Auth answered for (the user exists, or Auth says it is gone). */
  readonly checked: number;
  /** User ids that Auth says no longer exist, whose mapping was found. With neither `endBilling` nor `erase` nothing was done for them. */
  readonly gone: readonly string[];
  /** Mappings whose user could not be checked: an Auth error, a timeout, an answer that did not name the user, or a user id that is not valid. Nothing is ended for them. */
  readonly unchecked: number;
  /** Gone users whose billing was ended and whose mapping was removed (only for the ids passed in `endBilling`). */
  readonly ended: number;
  /** Reviewed users (`endBilling`, or `erase.users`) that were left alone: not gone at the first look, or not clearly gone at the second look, or the run stopped. */
  readonly changed: number;
  /** Set when `endBilling` or `erase` was given and the run did nothing for a safety reason: no user was found alive, or more users are gone than `maxGone`. */
  readonly stopped: 'no_user_found' | 'too_many_gone' | null;
  /** Reviewed users for which ending billing or erasing failed. A mapping that is still there is listed again by a later run. */
  readonly failed: number;
  /** Reviewed users for which `erase.eraseUser` finished. */
  readonly erased: number;
  /** The ids of the users whose billing was ended in this run (`endBilling`), in order. For trusted server code only: do not put them in a log. */
  readonly endedUsers: readonly string[];
  /** The ids of the users `erase.eraseUser` finished for in this run, in order. For trusted server code only: do not put them in a log. */
  readonly erasedUsers: readonly string[];
  /** The ids of the users for which ending billing or erasing failed in this run, in order. They are listed again by a later run. For trusted server code only: do not put them in a log. */
  readonly failedUsers: readonly string[];
  /** The customers that the erase function left alone because nothing proved they belong to the user (`skippedCustomers` of its answer or of its `ErasureIncompleteError`), added up over the run. Not counted in `failed`. */
  readonly skippedCustomers: number;
  /** Set when the run stopped at `maxMappings` with more mappings left: pass it as `startAfter` to the next run. Null when the run reached the last mapping. */
  readonly next: string | null;
}

const BATCH = 100;

function maxGoneOf(value: number | undefined): number {
  const n = value ?? 50;
  if (!Number.isInteger(n) || n < 1 || n > 10_000)
    throw new RangeError('maxGone must be a whole number from 1 to 10000');
  return n;
}

function runOf(run: DeletedUsersRun | undefined): {
  after: string | undefined;
  most: number | undefined;
} {
  if (run !== undefined && typeof run !== 'object')
    throw new TypeError('the run options must be an object');
  const after = run?.startAfter;
  if (
    after !== undefined &&
    (typeof after !== 'string' || after === '' || after.length > 1500 || after.includes('/'))
  )
    throw new TypeError('startAfter must be the next of an earlier run');
  const most = run?.maxMappings;
  if (most !== undefined && (!Number.isInteger(most) || most < 1 || most > 10_000_000))
    throw new RangeError('maxMappings must be a whole number from 1 to 10000000');
  return { after, most };
}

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
 * By default it only reports. To end billing, read the report, check `gone` yourself, and run again with `endBilling` set to the user ids you reviewed: it then looks those users up once more and ends billing and removes the mapping only for the ones still gone. Auth can only say "not found" for an id that is missing from its answer, so an Auth set up for the wrong project, or an empty answer, makes every user look gone; for that reason nothing is ended when no user is found alive or when more than `maxGone` users are gone.
 *
 * Only an explicit "not found" for the user id counts as gone. An Auth error, a timeout, an answer that does not name the user, or an answer that names it both ways
 * leaves the user unchecked, and nothing is ended for it. A run that is repeated finds the same users again until their mappings are removed.
 *
 * A run may cover only part of the mappings: `maxMappings` stops it after that many, and the report's `next` is then the cursor to pass as `startAfter` to the next run,
 * so a large base is checked in several short runs. With `erase` the reviewed users are erased with your function instead, behind the same two looks and guards. Every guard on ending (`no_user_found`, `maxGone`) is applied to the run's own part. Ending needs the same part
 * that listed the users: pass the same `startAfter` and `maxMappings` as the run whose report you reviewed, or a reviewed user outside the part counts as `changed`.
 */
export function createDeletedUsersCheck(
  options: CheckDeletedUsersOptions,
): (run?: DeletedUsersRun) => Promise<DeletedUsersReport> {
  const store = options.store as
    Partial<RemovableCustomerStore & ListableCustomerStore> | undefined;
  if (typeof store?.listMappings !== 'function')
    throw new TypeError('store must provide listMappings');
  if (typeof (options.auth as Partial<AuthUserLookup> | undefined)?.getUsers !== 'function')
    throw new TypeError('auth must provide getUsers');
  const isIdList = (list: unknown): boolean =>
    Array.isArray(list) && list.every((uid) => typeof uid === 'string');
  const billed = options.endBilling;
  if (billed !== undefined && !isIdList(billed))
    throw new TypeError('endBilling must be a list of user ids');
  const given = options.erase as
    Partial<NonNullable<CheckDeletedUsersOptions['erase']>> | null | undefined;
  if (given !== undefined) {
    if (typeof given?.eraseUser !== 'function' || !isIdList(given.users))
      throw new TypeError('erase must be { users, eraseUser }');
    if (billed !== undefined) throw new TypeError('pass endBilling or erase, not both');
  }
  const eraseUser = options.erase?.eraseUser;
  const reviewed = options.erase?.users ?? billed;
  const ms = timeoutOf(options.timeoutMs);
  const limit = maxGoneOf(options.maxGone);
  const say = (entry: CheckDeletedUsersLogEntry): void => {
    try {
      options.log?.(entry);
    } catch {
      /* a failing logger never changes an outcome */
    }
  };
  // The same step as the user-deleted handler; it also checks the store and the Stripe client at once, so a missing client fails here and not mid-run.
  const end =
    billed !== undefined && billed.length > 0
      ? createCustomerOnUserDeleted({
          store: options.store,
          ...(options.stripe === undefined ? {} : { stripe: options.stripe }),
        })
      : undefined;
  const list = options.store.listMappings.bind(options.store);

  /** One Auth lookup, within the time limit: the users found and the ids named as not found, or undefined when Auth could not answer. */
  const ask = async (
    uids: readonly string[],
  ): Promise<{ found: Set<unknown>; missing: Set<unknown> } | undefined> => {
    let answer: Awaited<ReturnType<AuthUserLookup['getUsers']>>;
    try {
      answer = await within(
        Promise.resolve().then(() => options.auth.getUsers(uids.map((uid) => ({ uid })))),
        ms,
      );
    } catch {
      return undefined;
    }
    const found = new Set<unknown>();
    const missing = new Set<unknown>();
    if (Array.isArray(answer.users))
      for (const u of answer.users as readonly ({ uid?: unknown } | null)[]) found.add(u?.uid);
    if (Array.isArray(answer.notFound))
      for (const n of answer.notFound) missing.add((n as { uid?: unknown } | null)?.uid);
    return { found, missing };
  };
  /** Only an explicit "not found" for the id, and no "found", means gone. */
  const isGone = (a: { found: Set<unknown>; missing: Set<unknown> }, uid: string): boolean =>
    a.missing.has(uid) && !a.found.has(uid);

  return async (run) => {
    const { after, most } = runOf(run);
    const gone: string[] = [];
    const tally = { checked: 0, unchecked: 0, ended: 0, erased: 0, failed: 0, changed: 0 };
    let alive = 0;
    const endedUsers: string[] = [];
    const erasedUsers: string[] = [];
    const failedUsers: string[] = [];
    let skippedCustomers = 0;
    const leftAlone = (from: unknown): void => {
      const n = (from as { skippedCustomers?: unknown } | null | undefined)?.skippedCustomers;
      if (typeof n === 'number' && Number.isSafeInteger(n) && n > 0) skippedCustomers += n;
    };
    const stopBilling = async (uid: string): Promise<void> => {
      try {
        await end?.({ data: { uid } });
        tally.ended += 1;
        endedUsers.push(uid);
        say({ code: 'billing_ended' });
      } catch {
        tally.failed += 1;
        failedUsers.push(uid);
        say({ code: 'billing_end_failed' });
      }
    };
    const erase = async (uid: string): Promise<void> => {
      try {
        const answer = await eraseUser?.({ data: { uid } });
        leftAlone(answer);
        // the user erasure answers `skipped` for an id it does not take: nothing was removed for it
        if ((answer as { skipped?: unknown } | null | undefined)?.skipped !== undefined)
          throw new Error('skipped');
        tally.erased += 1;
        erasedUsers.push(uid);
        say({ code: 'erase_done' });
      } catch (error) {
        leftAlone(error);
        tally.failed += 1;
        failedUsers.push(uid);
        say({ code: 'erase_failed' });
      }
    };
    const check = async (uids: readonly string[]): Promise<void> => {
      const valid = uids.filter((uid) => isUserId(uid));
      tally.unchecked += uids.length - valid.length;
      if (valid.length === 0) return;
      const answer = await ask(valid);
      if (answer === undefined) {
        tally.unchecked += valid.length;
        say({ code: 'batch_unchecked' });
        return;
      }
      for (const uid of valid) {
        if (answer.found.has(uid) && !answer.missing.has(uid)) {
          tally.checked += 1;
          alive += 1;
        } else if (isGone(answer, uid)) {
          tally.checked += 1;
          gone.push(uid);
          say({ code: 'user_gone' });
        } else tally.unchecked += 1;
      }
    };
    let batch: string[] = [];
    let read = 0;
    let next: string | null = null;
    let last: string | undefined;
    for await (const mapping of list(after === undefined ? undefined : { startAfter: after })) {
      if (typeof mapping.cursor !== 'string' || mapping.cursor === '')
        throw new TypeError(
          'the store must give each mapping a cursor: a string that is not empty',
        );
      if (after !== undefined && compareByBytes(mapping.cursor, after) <= 0)
        throw new Error(
          'the store did not start after startAfter: its listMappings must accept it',
        );
      if (most !== undefined && read === most) {
        next = last ?? null; // one more mapping exists: the next run starts after the last one read
        break;
      }
      read += 1;
      last = mapping.cursor;
      batch.push(mapping.uid);
      if (batch.length === BATCH) {
        await check(batch);
        batch = [];
      }
    }
    await check(batch);
    let stopped: DeletedUsersReport['stopped'] = null;
    if (reviewed !== undefined) {
      const wanted = new Set<string>(reviewed);
      const candidates = gone.filter((uid) => wanted.has(uid));
      tally.changed = [...wanted].filter((uid) => !candidates.includes(uid)).length;
      if (candidates.length > 0 && alive === 0) stopped = 'no_user_found';
      else if (candidates.length > 0 && gone.length > limit) stopped = 'too_many_gone';
      if (stopped === null) {
        // A second look at each user just before acting on it: a user that exists again, or that Auth cannot answer for now, is left alone.
        for (const uid of candidates) {
          const again = await ask([uid]);
          if (again === undefined || !isGone(again, uid)) {
            tally.changed += 1;
            continue;
          }
          if (eraseUser !== undefined) await erase(uid);
          else await stopBilling(uid);
        }
      } else tally.changed += candidates.length;
    }
    return {
      ...tally,
      gone: gone.sort(),
      endedUsers,
      erasedUsers,
      failedUsers,
      skippedCustomers,
      stopped,
      next,
    };
  };
}
