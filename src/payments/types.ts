/** The PaymentIntent fields the kit reads from Stripe. A real `stripe.paymentIntents.retrieve` result has all of them. */
export interface PaymentIntentObject {
  readonly id: string;
  readonly status: string;
  readonly amount: number;
  readonly currency: string;
  readonly livemode: boolean;
  /** Seconds since the epoch, set by Stripe. */
  readonly created: number;
  readonly customer: string | null;
  readonly metadata: Readonly<Record<string, string>>;
  readonly last_payment_error?: { readonly code?: string | null } | null;
}

/** The one Stripe call the payment handlers make. The event body is never trusted for state: the object is fetched again. */
export interface PaymentStripeClient {
  readonly paymentIntents: {
    retrieve(id: string): Promise<PaymentIntentObject>;
  };
}

/** What is kept about one payment. Identifiers, a status and amounts only: no card data, no email, no address. */
export interface PaymentState {
  readonly status: string;
  readonly amount: number;
  readonly currency: string;
  readonly firebaseUid: string;
  readonly customerId?: string;
  /** Stripe's own `created` time, in seconds. */
  readonly created: number;
  /** The time in milliseconds when the kit started fetching this state; a write from an earlier fetch never replaces a later one. */
  readonly observedAt: number;
  /** Stripe's short error code for a failed attempt, such as `card_declined`, or null. Always written, so a later success clears an earlier code. */
  readonly failureCode: string | null;
}

/** Where payment documents live. */
export interface PaymentStore {
  /**
   * Writes the state for one payment unless a newer or more final state is already stored. Resolves `written` or `stale`.
   * Fields that other events set on the same document are kept.
   */
  apply(paymentIntentId: string, state: PaymentState): Promise<'written' | 'stale'>;
}

/** Flags that refund and dispute events set on a payment document. They only ever go up; no money is moved or decided here. */
export interface PaymentFlags {
  /** True once any amount was refunded, including a partial refund. */
  readonly refunded?: boolean;
  /** The largest refunded amount seen, in the smallest currency unit. */
  readonly amountRefunded?: number;
  /** True once Stripe reports the charge as fully refunded. */
  readonly fullyRefunded?: boolean;
  /** True once a customer has disputed the payment. */
  readonly disputed?: boolean;
}

/** Where the flags are written: on the payment document, never on a document that does not exist. */
export interface PaymentFlagStore {
  /** Raises the flags on one payment. Resolves `missing`, writing nothing, when the payment has no document yet. */
  applyFlags(paymentIntentId: string, flags: PaymentFlags): Promise<'written' | 'missing'>;
}
