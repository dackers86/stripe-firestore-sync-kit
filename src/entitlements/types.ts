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
  /** The time in milliseconds when the kit started fetching this state; a write from an earlier fetch never replaces a later one. */
  readonly observedAt: number;
}

/** Where entitlement documents live, one per user. */
export interface EntitlementStore {
  /**
   * The revision of the user's record, or of its absence: an opaque string that every `apply` and every `clearCustomer` changes.
   */
  revision(uid: string): Promise<string>;
  /**
   * Writes the state unless a newer one is already stored, or the stored record says that this customer was deleted. Resolves
   * `written` or `stale`.
   */
  apply(uid: string, state: EntitlementState): Promise<'written' | 'stale'>;
  /**
   * Empties the features of every record that names the deleted customer, however many, and marks each, so that no later write
   * for that customer brings them back. Creates nothing and is safe to repeat. Resolves how many records name the customer, only
   * once all of them are emptied; otherwise it rejects, so that the event is delivered again. A store of your own must do the same:
   * never answer after emptying only some.
   */
  clearCustomer(customerId: string, observedAt: number): Promise<number>;
}
