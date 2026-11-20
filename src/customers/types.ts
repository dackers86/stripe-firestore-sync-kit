/**
 * The Customer fields the kit reads from Stripe, flat. A deleted customer answers only its id and `deleted: true`. Email, name, phone and address
 * are never read: the kit keeps none of them.
 */
export interface CustomerRecordObject {
  readonly id: string;
  /** Absent on a deleted customer. */
  readonly livemode?: boolean;
  readonly deleted?: boolean;
  /** Seconds since the epoch, set by Stripe. Absent on a deleted customer. */
  readonly created?: number;
  readonly metadata?: Readonly<Record<string, string>> | null;
  /** `none`, `exempt` or `reverse`, or null when Stripe sends none. */
  readonly tax_exempt?: string | null;
}

/** The tax ID fields the kit reads, flat. The value, the verified name and the verified address are never read: the kit keeps none of them. */
export interface TaxIdObject {
  readonly id: string;
  /** The tax ID type, for example `eu_vat`. */
  readonly type: string;
  /** `pending`, `verified`, `unverified` or `unavailable`, or null when Stripe sends none. */
  readonly verification_status: string | null;
}

/**
 * The Stripe calls the customer handlers make. The event body is never trusted for state: the customer is fetched again. `taxIds` is optional:
 * without it the tax ID events are not handled.
 */
export interface CustomerRecordsStripeClient {
  readonly customers: { retrieve(id: string): Promise<CustomerRecordObject> };
  readonly taxIds?: {
    /** Lists up to 100 of the customer's tax IDs; `hasMore` is true when there are more. */
    list(
      customerId: string,
    ): Promise<{ readonly data: readonly TaxIdObject[]; readonly hasMore: boolean }>;
  };
}

/** What is kept about one customer: the user id, the tax-exempt setting, whether it was deleted, and times. No email, name, address or phone. */
export interface CustomerRecordState {
  readonly firebaseUid: string;
  readonly deleted: false;
  readonly taxExempt: 'none' | 'exempt' | 'reverse' | null;
  /** Stripe's own `created` time, in seconds. */
  readonly created: number;
  /** The time in milliseconds when the kit started fetching this state; a write from an earlier fetch never replaces a later one. */
  readonly observedAt: number;
}

/** The tax IDs of one customer as the kit keeps them: type and verification status only. */
export interface TaxIdsState {
  readonly firebaseUid: string;
  /** Sorted by id. The list is replaced whole on every write, so a deleted tax ID disappears. */
  readonly taxIds: readonly {
    readonly id: string;
    readonly type: string;
    readonly status: 'pending' | 'verified' | 'unverified' | 'unavailable' | null;
  }[];
  /** True when the customer has more tax IDs than were listed. */
  readonly taxIdsTruncated: boolean;
  /** The time in milliseconds when the kit started fetching the list. It orders tax ID writes on their own, apart from `observedAt`. */
  readonly taxIdsObservedAt: number;
}

/** Where customer record documents live, one per Stripe customer. */
export interface CustomerRecordStore {
  /**
   * Writes the state unless a newer one is stored or the customer was deleted. Resolves `written` or `stale`. Fields that other code sets are kept.
   * With `taxIds` the tax ID list is written in the same transaction, ordered by its own time: the customer fields and the list are written together,
   * or one of them is left as it was when only that part is older than what is stored, and nothing is written when both are (`stale`).
   */
  apply(
    customerId: string,
    state: CustomerRecordState,
    taxIds?: TaxIdsState,
  ): Promise<'written' | 'stale'>;
  /**
   * Marks a stored customer deleted and clears its tax setting, keeping the user id. Resolves `absent` when no record exists (a customer the kit never
   * stored has no user id to attach one to), `stale` when a later fetch is already stored, else `written`.
   */
  markDeleted(customerId: string, observedAt: number): Promise<'written' | 'stale' | 'absent'>;
  /**
   * Writes the tax ID list unless a newer list is stored or the customer was deleted. Resolves `written`, `stale`, or `absent` when no record exists
   * (a record starts with a customer event, so a tax ID event alone never creates a partial one). Other fields are kept.
   */
  applyTaxIds(customerId: string, state: TaxIdsState): Promise<'written' | 'stale' | 'absent'>;
}
