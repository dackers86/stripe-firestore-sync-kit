/** One item of a subscription: the price it is for and its quantity, null when Stripe gives none (a metered price). */
export interface SubscriptionItem {
  readonly priceId: string;
  readonly quantity: number | null;
}

/**
 * The state of one Stripe subscription as the kit keeps it. Every value comes from a subscription that was fetched from Stripe,
 * never from a webhook event body. Times are seconds since the epoch, as Stripe sends them.
 */
export interface SubscriptionSnapshot {
  readonly id: string;
  readonly customerId: string;
  /** The Firebase user id written by the checkout function (on the subscription, or on its customer). Absent for a subscription the kit did not create. */
  readonly uid: string | undefined;
  /** The customer's own text metadata as Stripe sent it, read only for the `customerMetadata` check and never stored. Absent when the customer is deleted or was not expanded. */
  readonly customerMetadata?: Readonly<Record<string, string>>;
  /** True when Stripe says the customer was deleted: no user id can be read from it, and no later link to a user is possible. Absent is read as false. */
  readonly customerDeleted?: boolean;
  /** Stripe's own status word, for example `active`, `past_due` or `canceled`. */
  readonly status: string;
  readonly priceIds: readonly string[];
  /** The latest period end over the subscription's items, or null when it has none. */
  readonly currentPeriodEnd: number | null;
  readonly cancelAtPeriodEnd: boolean;
  /**
   * Stripe's `cancel_at`: when the subscription is set to end, in seconds since the epoch, or null when no end is set. A cancellation made in the customer portal
   * sets this and leaves `cancelAtPeriodEnd` false, so read this field, not the flag, to know that a subscription will end. Absent is read as null.
   */
  readonly cancelAt?: number | null;
  /** Stripe's `canceled_at`: when the customer or the application asked to cancel, in seconds since the epoch, or null. Absent is read as null. */
  readonly canceledAt?: number | null;
  /** When the trial ends or ended, in seconds since the epoch, or null when the subscription has no trial. Absent is read as null. */
  readonly trialEnd?: number | null;
  /** When Stripe created the subscription, in seconds since the epoch. Absent is read as unknown. */
  readonly created?: number | null;
  /** The items with their price ids and quantities. Absent is read as none. */
  readonly items?: readonly SubscriptionItem[];
  /** The pause of payment collection, or null when collection is not paused. `resumesAt` is in seconds since the epoch, or null. Absent is read as null. */
  readonly pauseCollection?: {
    readonly behavior: string;
    readonly resumesAt: number | null;
  } | null;
  /**
   * Stripe's `collection_details.requires_attention`: why an invoice of the subscription cannot collect payment, or null when nothing needs attention. The status does not
   * change for it, so an `active` subscription can have an invoice that cannot be finalized. `reason` is Stripe's word (`failed_invoice_finalization`),
   * `invoiceId` the invoice that failed and `failedAt` when, in seconds since the epoch; either is null when Stripe gives none. Absent is read as null.
   */
  readonly requiresAttention?: {
    readonly reason: string;
    readonly invoiceId: string | null;
    readonly failedAt: number | null;
  } | null;
  readonly livemode: boolean;
}

/** Where a subscription is fetched from. The real source calls Stripe; tests use a fake. Resolves null when Stripe has no such subscription. */
export interface SubscriptionSource {
  retrieve(subscriptionId: string): Promise<SubscriptionSnapshot | null>;
}

/** What is stored for a subscription. */
export interface StoredSubscription {
  readonly uid: string;
  /** The users the subscription left whose `afterWrite` run is not done; absent when none waits. */
  readonly movedFrom?: readonly string[];
  readonly customerId: string;
  readonly status: string;
  readonly priceIds: readonly string[];
  readonly currentPeriodEnd: Date | null;
  readonly cancelAtPeriodEnd: boolean;
  /** When the subscription is set to end (see `SubscriptionSnapshot.cancelAt`); null when no end is set, or for a state stored before the kit kept it. */
  readonly cancelAt: Date | null;
  /** When cancellation was asked for (see `SubscriptionSnapshot.canceledAt`); null when it was not, or for a state stored before the kit kept it. */
  readonly canceledAt: Date | null;
  readonly trialEnd: Date | null;
  readonly items: readonly SubscriptionItem[];
  readonly pauseCollection: { readonly behavior: string; readonly resumesAt: Date | null } | null;
  /** What needs attention on the subscription (see `SubscriptionSnapshot`), with the failure time as a date; null when nothing does. */
  readonly requiresAttention: {
    readonly reason: string;
    readonly invoiceId: string | null;
    readonly failedAt: Date | null;
  } | null;
  /** When Stripe created the subscription; null for a state stored before the kit kept it. */
  readonly created: Date | null;
  /** Milliseconds since the epoch at which the subscription was fetched from Stripe. */
  readonly syncedAtMs: number;
}

/** What the claims hook reads about one stored subscription of a user. `createdMs` is 0 when the creation time was not stored. */
export interface UserSubscription {
  readonly id: string;
  readonly status: string;
  readonly priceIds: readonly string[];
  readonly createdMs: number;
  /**
   * True when payment collection of the subscription is paused (Stripe's `pause_collection`, whatever its behaviour). Its status stays as it was, for example `active`.
   * Absent is read as not paused, so a store that does not give it keeps working.
   */
  readonly paused?: boolean;
}

/** The stored subscriptions of one user. `truncated` is true when the user has more than the `limit` that was asked for; `subscriptions` then holds `limit` of them. */
export interface UserSubscriptions {
  readonly subscriptions: readonly UserSubscription[];
  readonly truncated: boolean;
}

export type WriteResult = 'written' | 'conflict' | 'skipped_terminal';

/** Where subscription state lives. `upsert` keeps newer state: see `decideWrite`. */
export interface SubscriptionStore {
  /**
   * The revision of the stored record, or of its absence: an opaque string that every write changes. Read it before the subscription is
   * fetched from Stripe and give it to `upsert`.
   */
  revision(subscriptionId: string): Promise<string>;
  /**
   * Writes the fetched state in one atomic step when the record still has the revision `expected`, else answers `conflict` and writes nothing. A
   * canceled state is never replaced by another status, and replaces another status whatever the revision. `fetchedAtMs` is stored with the
   * state and orders nothing.
   */
  upsert(
    snapshot: SubscriptionSnapshot & {
      readonly uid: string;
      /** The users the subscription left whose `afterWrite` run is not done. The write replaces the stored list with this one; none or empty stores none. */
      readonly movedFrom?: readonly string[];
    },
    fetchedAtMs: number,
    expected: string,
  ): Promise<WriteResult>;
  /**
   * Optional. The user id and customer id stored for the subscription, or undefined when nothing is stored. When the fetched subscription has no
   * user id (its customer was deleted, or the user id was removed from it), the sync keeps the stored user id for the same customer, so that a
   * cancellation still reaches the user. A store without this read behaves as before: such a subscription is skipped as `no_uid`.
   * `movedFrom` is there only while a user the subscription left still waits for its `afterWrite` run (see `settleMoved`).
   */
  storedUser?(subscriptionId: string): Promise<
    | {
        readonly uid: string;
        readonly customerId: string;
        readonly movedFrom?: readonly string[];
      }
    | undefined
  >;
  /**
   * Optional, and only with `storedUser`. Takes `uids` out of the `movedFrom` list of the stored subscription, once the `afterWrite` run for each
   * of them has succeeded. It changes nothing else and leaves the revision as it is. Without it the store keeps no list, and the sync tries the
   * user a subscription left once, as it did before.
   */
  settleMoved?(subscriptionId: string, uids: readonly string[]): Promise<void>;
  /** Reads at most `limit` stored subscriptions of the user, in no particular order. */
  listForUser(uid: string, limit: number): Promise<UserSubscriptions>;
}

/** A subscription whose state the sync has just stored: the fetched snapshot with its user id. */
export type SubscriptionWritten = SubscriptionSnapshot & { readonly uid: string };
