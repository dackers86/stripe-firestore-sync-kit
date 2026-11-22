/**
 * A subscription that no user could be named for: neither the subscription nor its customer carried the user id when it was fetched.
 * Only ids and the status are kept, no personal data. `observedAtMs` is the time the kit started fetching the state; an older state never
 * replaces a newer one.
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
  /** Keeps the record unless a newer one is stored. Resolves `written` or `skipped_older`. */
  put(record: UnlinkedSubscription): Promise<'written' | 'skipped_older'>;
  /** Reads at most `limit` unlinked subscriptions of one customer. */
  listForCustomer(customerId: string, limit: number): Promise<UnlinkedList>;
  /** Reads at most `limit` unlinked subscriptions of any customer: the count for monitoring. */
  list(limit: number): Promise<UnlinkedList>;
  /** Removes the record of a subscription. Resolves true when there was one, so a repeat is harmless. */
  remove(subscriptionId: string): Promise<boolean>;
}
