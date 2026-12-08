/** The Customer fields the entitlement handler reads. */
export interface CustomerObject {
  readonly id: string;
  readonly livemode: boolean;
  /** True when the customer was deleted; a deleted customer has no metadata. */
  readonly deleted?: boolean;
  readonly metadata: Readonly<Record<string, string>> | null;
}

/** The active entitlements of one customer as a flat list of lookup keys. */
export interface ActiveEntitlements {
  readonly lookupKeys: readonly string[];
  /** True when the customer has more entitlements than the client was willing to list. */
  readonly truncated: boolean;
}

/** The Stripe calls the entitlement handler makes. The event is never trusted for the list: the customer and the entitlements are fetched again. */
export interface EntitlementsStripeClient {
  readonly customers: { retrieve(id: string): Promise<CustomerObject> };
  readonly entitlements: { listActive(customerId: string): Promise<ActiveEntitlements> };
}

/** What is kept about one user's entitlements: lookup keys and times only. */
export interface EntitlementState {
  readonly customerId: string;
  /** The lookup keys of the active entitlements, sorted and without duplicates. */
  readonly features: readonly string[];
  readonly truncated: boolean;
  /** The time in milliseconds when the kit started fetching this state, by the clock of the instance that fetched it. Kept for reading; it orders nothing. */
  readonly observedAt: number;
}

/** Where entitlement documents live, one per user. */
export interface EntitlementStore {
  /**
   * The revision of the user's record, or of its absence: an opaque string that every `apply` and every `clearCustomer` changes. Read it before the
   * entitlements are fetched and give it to `apply`.
   */
  revision(uid: string): Promise<string>;
  /**
   * Writes the state in one atomic step when the record still has the revision `expected`, else answers `conflict` and writes nothing, so that a
   * list fetched before another write never replaces it. A record that says this customer was deleted is never written again (`stale`). The
   * list of features is replaced whole; other fields are kept.
   */
  apply(
    uid: string,
    state: EntitlementState,
    expected: string,
  ): Promise<'written' | 'stale' | 'conflict'>;
  /**
   * Empties the features of every record that names the deleted customer, however many, and marks each, whatever its revision, so that no
   * later write for that customer brings them back. Each emptied record gets a new revision. Creates nothing and is safe to repeat. Resolves how many records name the customer, only
   * once all of them are emptied; otherwise it rejects, so that the event is delivered again. A store of your own must do the same:
   * never answer after emptying only some.
   */
  clearCustomer(customerId: string, observedAt: number): Promise<number>;
}
