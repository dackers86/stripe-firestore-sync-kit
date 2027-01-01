import type { RemovableCustomerStore } from '../checkout/types.js';
import type { ClaimsAuth } from '../claims/types.js';
import type { ErasedUserStore } from './erased-types.js';
import { assertErasedChoice } from './is-erased.js';
import {
  NOTHING_ENDED,
  assertBillingClient,
  cancelsSubscriptions,
  endBilling,
  type BillingEnded,
} from './end-billing.js';
import type { ErasureDatabase, ErasureStripeClient } from './types.js';
import { CustomerSearchUnavailableError } from './search-unavailable.js';
import { isMissing } from '../catalogue/stripe-client.js';
import { checkedCustomerMetadata, type CustomerMetadata } from '../customers/extra-metadata.js';
import { isErasableUserId, isUserId } from '../user-id.js';

/** True when no entry is required, or when the metadata holds every required entry with exactly the same text. */
function hasEntries(
  metadata: Readonly<Record<string, string>> | undefined,
  required: Readonly<Record<string, string>> | undefined,
): boolean {
  if (required === undefined) return true;
  return Object.entries(required).every(
    ([key, value]) =>
      metadata !== undefined && Object.hasOwn(metadata, key) && metadata[key] === value,
  );
}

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
  /** `erasure_done`, `erasure_incomplete`, `invalid_user` or `customer_search_unavailable` (the customer search was refused for good; the run goes on). */
  readonly code: string;
  /** How many discovered customer ids were not acted on because they were not proven to belong to the user. A count only, never an id. */
  readonly skippedCustomers?: number;
}

export interface UserErasureOptions {
  readonly db: ErasureDatabase;
  /** The user-to-customer mapping. It is removed last, so a retry can still find the customer. */
  readonly store: RemovableCustomerStore;
  readonly collections?: ErasureCollections;
  /** Optional. Clears the claim the claims hook owns (default `subscription`) and leaves the user's other claims alone. */
  readonly claims?: { readonly auth: ClaimsAuth; readonly claimName?: string };
  /**
   * Required. Marks the user as erased before anything is removed or canceled, so that a webhook event for the user, also one the cancellation itself
   * causes, is skipped (`user_erased`) by the handlers that were given the same store, and does not write the records again. The mark is kept. If it cannot
   * be written the records are still removed, and the run ends with the step `marker` failed. Pass `false` only if events must be allowed to write them.
   */
  readonly erased: ErasedUserStore | false;
  /** Needed unless `cancelSubscriptions` is false: see `createErasureStripeClient`. */
  readonly stripe?: ErasureStripeClient;
  /**
   * On by default. Before anything is removed, the user's customers have their open Checkout Sessions expired and their subscription schedules and
   * subscriptions canceled at once, with no final invoice and no proration; this cannot be undone. If something can still bill, the run rejects
   * with the step `cancelSubscriptions`, removes nothing and keeps the mapping, so a retry can finish. Set false to leave Stripe as it is: the
   * user then goes on being billed unless you end the subscriptions yourself. With `deleteStripeCustomer` the same is done before the customer is
   * deleted, so that nothing rests on what the deletion itself cancels.
   */
  readonly cancelSubscriptions?: boolean;
  /**
   * Off by default. When true the user's Stripe customer is deleted. Deleting a customer cancels its active subscriptions immediately, and Stripe
   * keeps its own records of payments and invoices (see the erasure document). Needs `stripe`.
   */
  readonly deleteStripeCustomer?: boolean;
  /**
   * On by default. Set false where Stripe does not offer the customer search, or the key may not read customers, to skip it: the erasure then
   * acts on the customers that the mapping and the customer records prove, and a customer made without a mapping is not found. Left on, a refusal
   * that cannot go away does the same and is reported (`customerSearchUnavailable` in the result, and the log code `customer_search_unavailable`);
   * a temporary fault still stops the run, so that a retry finishes.
   */
  readonly customerSearch?: boolean;
  /**
   * Optional. The same `customerMetadata` that the checkout, payment sheet and Auth functions create customers with. When it is set, a customer found only
   * by the search of Stripe's customers, or only by a customer record, counts as the user's only if Stripe's customer carries every entry exactly, so that an
   * app that shares the Stripe account never ends the billing of, or deletes, another app's customer for the same user id. A found customer that does not
   * match is left alone and counted in `skippedCustomers`. Only the customer that the mapping holds for the user is still trusted without the check. Set it
   * whenever two apps share one Stripe account.
   */
  readonly customerMetadata?: CustomerMetadata;
  readonly log?: (entry: ErasureLogEntry) => void;
}

/** The part of a user-deleted event that the function reads: the user's id. Nothing else in it is read. */
export interface UserErasureEvent {
  readonly data?: { readonly uid?: unknown };
}

export interface ErasureSummary extends BillingEnded {
  /** How many documents were removed from each collection. */
  readonly removed: Readonly<Record<keyof ErasureCollections, number>>;
  readonly claimsCleared: boolean;
  readonly stripeCustomersDeleted: number;
  /** True when the mapping existed and was removed in this run. */
  readonly mappingRemoved: boolean;
  /** How many discovered customer ids were left alone because nothing proved they belong to this user (see `createUserErasure`). */
  readonly skippedCustomers: number;
  /** True when Stripe refused the customer search for good in this run: a customer that was made without a mapping could not be looked for. */
  readonly customerSearchUnavailable: boolean;
}

/**
 * Thrown when a run could not finish. It names the steps that failed (fixed words) and nothing else: no user id, customer id or message. The mapping
 * is kept until every step has worked, so the platform's retry, or a second call, finishes the job.
 */
export class ErasureIncompleteError extends Error {
  readonly steps: readonly string[];
  /** The number of customer ids left alone so far (see `ErasureSummary`); never an id. */
  readonly skippedCustomers: number;
  constructor(steps: readonly string[], skippedCustomers = 0) {
    super(`erasure is incomplete: ${steps.join(', ')}`);
    this.name = 'ErasureIncompleteError';
    this.steps = steps;
    this.skippedCustomers = skippedCustomers;
  }
}

const COLLECTION = /^[A-Za-z][A-Za-z0-9_-]{0,99}$/;
const CUSTOMER_ID = /^cus_[A-Za-z0-9_]{1,200}$/;
const CLAIM_NAME = /^[a-z][a-z0-9_]{0,31}$/;
const PAGE = 100;
const MAX_ROUNDS = 10_000;
/** Most customer records, or subscriptions, that one user may have for discovery to read; more fails the erasure instead of leaving some behind. */
const MAX_DISCOVERED = 5_000;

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
 * Builds the erasure function: for a deleted user it first ends what can still bill the user (see `cancelSubscriptions`), then removes every Firestore record the kit keeps for that user (payments, invoices, Checkout sessions,
 * subscriptions, unlinked subscriptions of the user's customers, entitlements, customer records, trial markers and the customer mapping), clears the kit's
 * claim, and optionally deletes the Stripe customer. It is meant for the Auth user-deleted trigger or for trusted server code: it reads only the user id of
 * the event, and it is never a function a client may call.
 *
 * A customer id is acted on (billing ended, unlinked subscriptions removed, Stripe customer deleted) only when it is proven to belong to this user: it is the id the
 * customer mapping holds for the user, or the customer record of that id names this user in `firebaseUid`. An id found only through a subscription or the
 * entitlement document, with no such proof (no record, a record that names another user or no user), is left alone and counted in `skippedCustomers`.
 *
 * It is idempotent and retryable. Nothing is removed while billing could not be ended; after that every step runs even if another failed, except that the customer records stay when deleting the customer or its unlinked subscriptions failed; if any failed it rejects with `ErasureIncompleteError` and keeps the mapping,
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
  assertErasedChoice(options.erased);
  const marker =
    options.erased === false ? undefined : (options.erased as Partial<ErasedUserStore>);
  if (marker !== undefined && typeof marker.mark !== 'function') {
    throw new TypeError('erased must provide mark');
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
  if (options.customerSearch !== undefined && typeof options.customerSearch !== 'boolean') {
    throw new TypeError('customerSearch must be true or false');
  }
  const searching = options.customerSearch !== false;
  const customerMetadata = checkedCustomerMetadata(options.customerMetadata);
  const cancelling = cancelsSubscriptions(options.cancelSubscriptions);
  const billing: unknown = options.stripe;
  if (cancelling) assertBillingClient(billing);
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

  /** Takes the value out of the list field of every document that has it in the list, a page at a time. The documents stay. */
  async function dropFromLists(collection: string, field: string, value: string): Promise<void> {
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      const page = await database
        .collection(collection)
        .where(field, 'array-contains', value)
        .limit(PAGE)
        .get();
      if (page.docs.length === 0) return;
      await Promise.all(
        page.docs.map((doc) => {
          const list: unknown = doc.data()[field];
          const kept = Array.isArray(list) ? list.filter((item: unknown) => item !== value) : [];
          const ref = database.collection(collection).doc(doc.id);
          const update = ref.update?.bind(ref);
          if (update === undefined) throw new TypeError('the database cannot update a document');
          return update({ [field]: kept });
        }),
      );
    }
    throw new Error('too many rounds');
  }

  return async (event) => {
    const uid: unknown = (event as UserErasureEvent | null | undefined)?.data?.uid;
    // Erasure asks less of an id than the rest of the kit does: a record stored under an older, looser rule must still be erasable. The records are found
    // by the `firebaseUid` or `uid` field; the entitlement document is read by id only when the id is valid in a Firestore document id.
    if (!isErasableUserId(uid)) {
      say({ code: 'invalid_user' });
      return { skipped: 'invalid_user' };
    }
    const documentId = isUserId(uid);
    const failed: string[] = [];
    // The mark comes first, so that an event that arrives while the records are being removed is skipped too. A failure to write it does not stop the
    // erasure: it is reported at the end (and not before the records are gone), so that a retry writes it.
    let markerFailed = false;
    if (marker?.mark !== undefined) {
      try {
        await marker.mark(uid);
      } catch {
        markerFailed = true;
      }
    }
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

    // Find the user's customers before anything is removed. An id is trusted when the mapping holds it for this user or when its customer record names
    // this user; an id found only through a subscription or the entitlement document must pass the same test or it is skipped and counted.
    const customers = new Set<string>();
    let searchUnavailable = false;
    const skipped = new Set<string>();
    const isCustomerId = (value: unknown): value is string =>
      typeof value === 'string' && CUSTOMER_ID.test(value);
    /** With `customerMetadata` set, a customer that only a record names is the user's only if Stripe's customer carries every entry; a deleted customer has nothing left to end. */
    const carriesEntries = async (id: string): Promise<boolean> => {
      if (customerMetadata === undefined) return true;
      const retrieve = stripe?.customers?.retrieve;
      if (retrieve === undefined) return false;
      try {
        const found = await retrieve.call(stripe?.customers, id);
        return found.deleted === true || hasEntries(found.metadata, customerMetadata);
      } catch (error) {
        if (isMissing(error)) return false;
        throw error;
      }
    };
    await attempt('discovery', async () => {
      const mapped = await mapping.get(uid);
      if (isCustomerId(mapped)) customers.add(mapped);
      const records = await database
        .collection(names.customerRecords)
        .where('firebaseUid', '==', uid)
        .limit(MAX_DISCOVERED + 1)
        .get();
      if (records.docs.length > MAX_DISCOVERED) throw new Error('too many customer records');
      // A customer record names the user: a record kept from before `customerMetadata` was set may be another app's customer, so with the setting on, Stripe's
      // own metadata has to confirm it (below).
      const recorded = new Set<string>();
      for (const doc of records.docs) if (isCustomerId(doc.id)) recorded.add(doc.id);
      // A customer made without a mapping (the write was lost) names the user in its metadata: Stripe's own search finds it, and the metadata is the
      // proof, as the customer record's `firebaseUid` is. A client without the search skips this.
      // A refusal that cannot go away (the search is not offered, or the key may not read customers) is reported and the run goes on with the customers
      // proven otherwise; any other failure is temporary and stops the run before anything is removed, so a retry finishes.
      // With `customerMetadata` set, the search only proves a customer that carries every entry exactly: another app that shares the account may have a customer
      // for the same user id. A found customer without them is not acted on, and is counted below.
      let found:
        | Awaited<ReturnType<NonNullable<ErasureStripeClient['customers']['findByFirebaseUid']>>>
        | undefined;
      if (searching) {
        try {
          found = await stripe?.customers?.findByFirebaseUid?.(uid);
        } catch (error) {
          if (!(error instanceof CustomerSearchUnavailableError)) throw error;
          searchUnavailable = true;
          say({ code: 'customer_search_unavailable' });
        }
      }
      const unmatched = new Set<string>();
      for (const customer of found ?? []) {
        if (!isCustomerId(customer.id)) continue;
        if (hasEntries(customer.metadata, customerMetadata)) customers.add(customer.id);
        else unmatched.add(customer.id);
      }
      const claimed = new Set<string>();
      const subscriptions = await database
        .collection(names.subscriptions)
        .where('uid', '==', uid)
        .limit(MAX_DISCOVERED + 1)
        .get();
      if (subscriptions.docs.length > MAX_DISCOVERED) throw new Error('too many subscriptions');
      for (const doc of subscriptions.docs) {
        const id = doc.data()['customerId'];
        if (isCustomerId(id)) claimed.add(id);
      }
      const entitlement = documentId
        ? (await database.collection(names.entitlements).doc(uid).get()).data()
        : undefined;
      if (isCustomerId(entitlement?.['customerId'])) claimed.add(entitlement['customerId']);
      for (const id of claimed) {
        if (customers.has(id) || recorded.has(id)) continue;
        const record = await database.collection(names.customerRecords).doc(id).get();
        if (record.exists && record.data()?.['firebaseUid'] === uid) recorded.add(id);
        else skipped.add(id);
      }
      for (const id of recorded) {
        if (customers.has(id)) continue;
        if (await carriesEntries(id)) customers.add(id);
        else skipped.add(id);
      }
      for (const id of unmatched) if (!customers.has(id)) skipped.add(id);
    });
    if (failed.length > 0) {
      say({ code: 'erasure_incomplete', skippedCustomers: skipped.size });
      throw new ErasureIncompleteError(failed, skipped.size);
    }
    if (markerFailed) failed.push('marker');

    // Billing ends before anything is removed: while it cannot, the records and the mapping stay, so that a retry finds every customer again.
    let ended = NOTHING_ENDED;
    if (cancelling) {
      assertBillingClient(billing);
      for (const id of customers) {
        try {
          const one = await endBilling(billing, id);
          ended = {
            sessionsExpired: ended.sessionsExpired + one.sessionsExpired,
            schedulesCanceled: ended.schedulesCanceled + one.schedulesCanceled,
            subscriptionsCanceled: ended.subscriptionsCanceled + one.subscriptionsCanceled,
          };
        } catch {
          if (!failed.includes('cancelSubscriptions')) failed.push('cancelSubscriptions');
        }
      }
      if (failed.includes('cancelSubscriptions')) {
        say({ code: 'erasure_incomplete', skippedCustomers: skipped.size });
        throw new ErasureIncompleteError(failed, skipped.size);
      }
    }

    let stripeDeleted = 0;
    if (deleteCustomer) {
      await attempt('stripeCustomer', async () => {
        const client = stripe as ErasureStripeClient;
        for (const id of customers) {
          try {
            await client.customers.del(id);
            stripeDeleted += 1;
          } catch (error) {
            // an earlier run may have deleted it: Stripe refuses a second deletion but still answers the customer as deleted
            const found = await client.customers.retrieve?.(id);
            if (found?.deleted !== true) throw error;
          }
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
    // Without a mapping or the search, a customer record is the only way a retry finds the customer: it stays until the customer is dealt with.
    if (!failed.includes('stripeCustomer') && !failed.includes('unlinkedSubscriptions')) {
      await attempt('customerRecords', async () => {
        removed.customerRecords += await removeWhere(names.customerRecords, 'firebaseUid', uid);
      });
    }
    await attempt('subscriptions', async () => {
      removed.subscriptions += await removeWhere(names.subscriptions, 'uid', uid);
      // another user's subscription that this user left keeps the id in its `movedFrom` list until a hook settles it
      await dropFromLists(names.subscriptions, 'movedFrom', uid);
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
      if (!documentId) return; // no entitlement document can exist under an id that is not a document id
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
      say({ code: 'erasure_incomplete', skippedCustomers: skipped.size });
      throw new ErasureIncompleteError(failed, skipped.size);
    }
    const mappingRemoved = await mapping.remove(uid);
    say({ code: 'erasure_done', skippedCustomers: skipped.size });
    return {
      ...ended,
      removed,
      claimsCleared,
      stripeCustomersDeleted: stripeDeleted,
      mappingRemoved,
      skippedCustomers: skipped.size,
      customerSearchUnavailable: searchUnavailable,
    };
  };
}
