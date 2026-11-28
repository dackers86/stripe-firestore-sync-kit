import type { WriteResult } from './types.js';

/**
 * A subscription that no user could be named for: neither the subscription nor its customer carried the user id when it was fetched.
 * Only ids and the status are kept, no personal data. `observedAtMs` is the time the kit started fetching the state; it orders nothing.
 */
export interface UnlinkedSubscription {
  readonly id: string;
  readonly customerId: string;
  readonly status: string;
  readonly priceIds: readonly string[];
  readonly observedAtMs: number;
}

/** A bounded read of unlinked records. `truncated` is true when there are more than the `limit` that was asked for. */
export interface UnlinkedList {
  readonly records: readonly UnlinkedSubscription[];
  readonly truncated: boolean;
}

/** Where unlinked subscriptions are kept until their customer is linked to a user. */
export interface UnlinkedStore {
  /**
   * The revision of the record of a subscription, or of its absence: an opaque string that every write changes. Read it before the
   * subscription is fetched from Stripe and give it to `put`.
   */
  revision(subscriptionId: string): Promise<string>;
  /**
   * Writes the record in one atomic step when it still has the revision `expected`, else answers `conflict` and writes nothing. A canceled
   * state is never replaced by another status (`skipped_terminal`), and replaces another status whatever the revision.
   */
  put(record: UnlinkedSubscription, expected: string): Promise<WriteResult>;
  /** Reads at most `limit` unlinked subscriptions of one customer. */
  listForCustomer(customerId: string, limit: number): Promise<UnlinkedList>;
  /** Reads at most `limit` unlinked subscriptions of any customer: the count for monitoring. */
  list(limit: number): Promise<UnlinkedList>;
  /** Removes the record of a subscription. Resolves true when there was one, so a repeat is harmless. */
  remove(subscriptionId: string): Promise<boolean>;
}
