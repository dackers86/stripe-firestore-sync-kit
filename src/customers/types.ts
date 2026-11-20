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

/** The one Stripe call the customer handlers make. The event body is never trusted for state: the customer is fetched again. */
export interface CustomerRecordsStripeClient {
  readonly customers: { retrieve(id: string): Promise<CustomerRecordObject> };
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

/** Where customer record documents live, one per Stripe customer. */
export interface CustomerRecordStore {
  /** Writes the state unless a newer one is stored or the customer was deleted. Resolves `written` or `stale`. Fields that other code sets are kept. */
  apply(customerId: string, state: CustomerRecordState): Promise<'written' | 'stale'>;
  /**
   * Marks a stored customer deleted and clears its tax setting, keeping the user id. Resolves `absent` when no record exists (a customer the kit never
   * stored has no user id to attach one to), `stale` when a later fetch is already stored, else `written`.
   */
  markDeleted(customerId: string, observedAt: number): Promise<'written' | 'stale' | 'absent'>;
}
