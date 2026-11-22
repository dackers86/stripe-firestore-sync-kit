import type { RemovableCustomerStore } from '../checkout/types.js';
import type { ClaimsAuth } from '../claims/types.js';
import type { ErasureDatabase, ErasureStripeClient } from './types.js';

/** The collections the erasure removes records from. Each name is a default that the app may have changed when it created the store. */
export interface ErasureCollections {
  /** One document per payment, found by `firebaseUid`. Default `stripePayments`. */
  readonly payments?: string;
  /** One document per invoice, found by `firebaseUid`. Default `stripeInvoices`. */
  readonly invoices?: string;
  /** One document per Checkout session, found by `firebaseUid`. Default `stripeCheckoutSessions`. */
  readonly checkoutSessions?: string;
  /** One document per subscription, found by `uid`. Default `stripeSubscriptions`. */
  readonly subscriptions?: string;
  /** One document per unlinked subscription, found by the user's customer id. Default `stripeUnlinkedSubscriptions`. */
  readonly unlinkedSubscriptions?: string;
  /** One document per user, its id the user id. Default `stripeEntitlements`. */
  readonly entitlements?: string;
  /** One document per customer, found by `firebaseUid` and by the user's customer id. Default `stripeCustomerRecords`. */
  readonly customerRecords?: string;
  /** One document per user and price, found by `uid`. Default `stripeTrials`. */
  readonly trials?: string;
}

/** A log line: a fixed code and nothing else, never a user id, customer id or error message. */
export interface ErasureLogEntry {
  /** `erasure_done`, `erasure_incomplete` or `invalid_user`. */
  readonly code: string;
}

export interface UserErasureOptions {
  readonly db: ErasureDatabase;
  /** The user-to-customer mapping. It is removed last, so a retry can still find the customer. */
  readonly store: RemovableCustomerStore;
  readonly collections?: ErasureCollections;
  /** Optional. Clears the claim the claims hook owns (default `subscription`) and leaves the user's other claims alone. */
  readonly claims?: { readonly auth: ClaimsAuth; readonly claimName?: string };
  /** Only used when `deleteStripeCustomer` is true. */
  readonly stripe?: ErasureStripeClient;
  /**
   * Off by default. When true the user's Stripe customer is deleted. Deleting a customer cancels its active subscriptions immediately, and Stripe
   * keeps its own records of payments and invoices (see the erasure document). Needs `stripe`.
   */
  readonly deleteStripeCustomer?: boolean;
  readonly log?: (entry: ErasureLogEntry) => void;
}

/** The part of a user-deleted event that the function reads: the user's id. Nothing else in it is read. */
export interface UserErasureEvent {
  readonly data?: { readonly uid?: unknown };
}

export interface ErasureSummary {
  /** How many documents were removed from each collection. */
  readonly removed: Readonly<Record<keyof ErasureCollections, number>>;
  readonly claimsCleared: boolean;
  readonly stripeCustomersDeleted: number;
  /** True when the mapping existed and was removed in this run. */
  readonly mappingRemoved: boolean;
}

/**
 * Thrown when a run could not finish. It names the steps that failed (fixed words) and nothing else: no user id, customer id or message. The mapping
 * is kept until every step has worked, so the platform's retry, or a second call, finishes the job.
 */
export class ErasureIncompleteError extends Error {
  readonly steps: readonly string[];
  constructor(steps: readonly string[]) {
    super(`erasure is incomplete: ${steps.join(', ')}`);
    this.name = 'ErasureIncompleteError';
    this.steps = steps;
  }
}

const UID = /^[^\p{C}\s]{1,128}$/u;
const COLLECTION = /^[A-Za-z][A-Za-z0-9_-]{0,99}$/;
const CUSTOMER_ID = /^cus_[A-Za-z0-9_]{1,200}$/;
const CLAIM_NAME = /^[a-z][a-z0-9_]{0,31}$/;
const PAGE = 100;
const MAX_ROUNDS = 10_000;

const DEFAULTS: Readonly<Record<keyof ErasureCollections, string>> = {
  payments: 'stripePayments',
  invoices: 'stripeInvoices',
  checkoutSessions: 'stripeCheckoutSessions',
  subscriptions: 'stripeSubscriptions',
  unlinkedSubscriptions: 'stripeUnlinkedSubscriptions',
  entitlements: 'stripeEntitlements',
  customerRecords: 'stripeCustomerRecords',
  trials: 'stripeTrials',
};

/**
 * Builds the erasure function: for a deleted user it removes every Firestore record the kit keeps for that user (payments, invoices, Checkout sessions,
 * subscriptions, unlinked subscriptions of the user's customers, entitlements, customer records, trial markers and the customer mapping), clears the kit's
 * claim, and optionally deletes the Stripe customer. It is meant for the Auth user-deleted trigger or for trusted server code: it reads only the user id of
 * the event, and it is never a function a client may call.
 *
 * It is idempotent and retryable. Every step runs even if another failed; if any failed it rejects with `ErasureIncompleteError` and keeps the mapping,
 * so a retry still finds the customer. A repeat run removes nothing and succeeds. Event records (`stripeEvents`) hold no user id and are not touched.
 */
export function createUserErasure(
  options: UserErasureOptions,
): (event: UserErasureEvent) => Promise<ErasureSummary | { readonly skipped: 'invalid_user' }> {
  const db = options.db as Partial<ErasureDatabase> | undefined;
  if (typeof db?.collection !== 'function') throw new TypeError('db must be a Firestore database');
  const store = options.store as Partial<RemovableCustomerStore> | undefined;
  if (typeof store?.get !== 'function' || typeof store.remove !== 'function') {
    throw new TypeError('store must provide get and remove');
  }
  const given: Record<string, unknown> = { ...options.collections };
  const names = { ...DEFAULTS } as Record<keyof ErasureCollections, string>;
  for (const [key, value] of Object.entries(given)) {
    if (!Object.hasOwn(DEFAULTS, key)) throw new TypeError('collections holds an unknown name');
    if (typeof value !== 'string' || !COLLECTION.test(value)) {
      throw new TypeError('collections must hold valid collection names');
    }
    names[key as keyof ErasureCollections] = value;
  }
  let claimName: string | undefined;
  if (options.claims !== undefined) {
    const auth = options.claims.auth as Partial<ClaimsAuth> | undefined;
    if (typeof auth?.getUser !== 'function' || typeof auth.setCustomUserClaims !== 'function') {
      throw new TypeError('claims.auth must provide getUser and setCustomUserClaims');
    }
    claimName = options.claims.claimName ?? 'subscription';
    if (!CLAIM_NAME.test(claimName))
      throw new TypeError('claims.claimName is not a valid claim name');
  }
  const deleteCustomer = options.deleteStripeCustomer === true;
  const stripe = options.stripe as Partial<ErasureStripeClient> | undefined;
  if (deleteCustomer && typeof stripe?.customers?.del !== 'function') {
    throw new TypeError('deleteStripeCustomer needs a stripe client with customers.del');
  }
  const database = options.db;
  const mapping = options.store;

  const say = (entry: ErasureLogEntry): void => {
    try {
      options.log?.(entry);
    } catch {
      /* a failing logger never changes an outcome */
    }
  };

  /** Removes every document of the collection whose field equals the value, a page at a time; resolves how many. */
  async function removeWhere(
    collection: string,
    field: string,
    value: string,
    seen?: (data: Record<string, unknown>, id: string) => void,
  ): Promise<number> {
    let removed = 0;
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      const page = await database
        .collection(collection)
        .where(field, '==', value)
        .limit(PAGE)
        .get();
      if (page.docs.length === 0) return removed;
      for (const doc of page.docs) seen?.(doc.data(), doc.id);
      await Promise.all(
        page.docs.map((doc) => database.collection(collection).doc(doc.id).delete()),
      );
      removed += page.docs.length;
    }
    throw new Error('too many rounds');
  }

  return async (event) => {
    const uid: unknown = (event as UserErasureEvent | null | undefined)?.data?.uid;
    if (typeof uid !== 'string' || !UID.test(uid)) {
      say({ code: 'invalid_user' });
      return { skipped: 'invalid_user' };
    }
    const failed: string[] = [];
    const removed: Record<keyof ErasureCollections, number> = {
      payments: 0,
      invoices: 0,
      checkoutSessions: 0,
      subscriptions: 0,
      unlinkedSubscriptions: 0,
      entitlements: 0,
      customerRecords: 0,
      trials: 0,
    };
    const attempt = async <T>(step: string, fn: () => Promise<T>): Promise<T | undefined> => {
      try {
        return await fn();
      } catch {
        failed.push(step);
        return undefined;
      }
    };

    // Find the user's customers before anything is removed: from the mapping, the customer records, the subscriptions and the entitlement document.
    const customers = new Set<string>();
    const note = (value: unknown): void => {
      if (typeof value === 'string' && CUSTOMER_ID.test(value)) customers.add(value);
    };
    await attempt('discovery', async () => {
      note(await mapping.get(uid));
      for (const [collection, field] of [
        [names.customerRecords, 'firebaseUid'],
        [names.subscriptions, 'uid'],
      ] as const) {
        const page = await database
          .collection(collection)
          .where(field, '==', uid)
          .limit(PAGE)
          .get();
        for (const doc of page.docs) {
          if (collection === names.customerRecords) {
            note(doc.id);
          } else note(doc.data()['customerId']);
        }
      }
      note((await database.collection(names.entitlements).doc(uid).get()).data()?.['customerId']);
    });
    if (failed.length > 0) {
      say({ code: 'erasure_incomplete' });
      throw new ErasureIncompleteError(failed);
    }

    let stripeDeleted = 0;
    if (deleteCustomer) {
      await attempt('stripeCustomer', async () => {
        for (const id of customers) {
          await (stripe as ErasureStripeClient).customers.del(id);
          stripeDeleted += 1;
        }
      });
    }
    await attempt('unlinkedSubscriptions', async () => {
      for (const id of customers) {
        removed.unlinkedSubscriptions += await removeWhere(
          names.unlinkedSubscriptions,
          'customerId',
          id,
        );
      }
    });
    await attempt('customerRecords', async () => {
      removed.customerRecords += await removeWhere(names.customerRecords, 'firebaseUid', uid);
      for (const id of customers) {
        const ref = database.collection(names.customerRecords).doc(id);
        if ((await ref.get()).exists) {
          await ref.delete();
          removed.customerRecords += 1;
        }
      }
    });
    await attempt('subscriptions', async () => {
      removed.subscriptions += await removeWhere(names.subscriptions, 'uid', uid);
    });
    await attempt('payments', async () => {
      removed.payments += await removeWhere(names.payments, 'firebaseUid', uid);
    });
    await attempt('invoices', async () => {
      removed.invoices += await removeWhere(names.invoices, 'firebaseUid', uid);
    });
    await attempt('checkoutSessions', async () => {
      removed.checkoutSessions += await removeWhere(names.checkoutSessions, 'firebaseUid', uid);
    });
    await attempt('entitlements', async () => {
      const ref = database.collection(names.entitlements).doc(uid);
      if ((await ref.get()).exists) {
        await ref.delete();
        removed.entitlements += 1;
      }
    });
    await attempt('trials', async () => {
      removed.trials += await removeWhere(names.trials, 'uid', uid);
    });
    let claimsCleared = false;
    if (claimName !== undefined && options.claims !== undefined) {
      const { auth } = options.claims;
      const name = claimName;
      await attempt('claims', async () => {
        let current: Readonly<Record<string, unknown>> | undefined;
        try {
          current = (await auth.getUser(uid)).customClaims;
        } catch (error) {
          if ((error as { code?: unknown } | null)?.code === 'auth/user-not-found') return;
          throw error;
        }
        if (current === undefined || !Object.hasOwn(current, name)) return;
        const rest = Object.fromEntries(Object.entries(current).filter(([key]) => key !== name));
        await auth.setCustomUserClaims(uid, Object.keys(rest).length === 0 ? null : rest);
        claimsCleared = true;
      });
    }
    if (failed.length > 0) {
      say({ code: 'erasure_incomplete' });
      throw new ErasureIncompleteError(failed);
    }
    const mappingRemoved = await mapping.remove(uid);
    say({ code: 'erasure_done' });
    return { removed, claimsCleared, stripeCustomersDeleted: stripeDeleted, mappingRemoved };
  };
}
