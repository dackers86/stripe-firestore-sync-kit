import type { InvoiceObject } from '../invoices/types.js';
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

/** The Checkout Session fields read for an order with nothing to pay, which has no PaymentIntent. */
export interface NoCostSessionObject {
  readonly id: string;
  /** `open`, `complete` or `expired`. */
  readonly status: string | null;
  /** `paid` or `no_payment_required` when there was nothing to pay. */
  readonly payment_status: string;
  readonly payment_intent: string | null;
  readonly amount_total: number | null;
  readonly currency: string | null;
  readonly livemode: boolean;
  /** Seconds since the epoch, set by Stripe. */
  readonly created: number;
  readonly customer: string | null;
  readonly metadata: Readonly<Record<string, string>> | null;
}

/** The Stripe calls the payment handlers make. The event body is never trusted for state: the object is fetched again. */
export interface PaymentStripeClient {
  readonly paymentIntents: {
    retrieve(id: string): Promise<PaymentIntentObject>;
  };
  /**
   * Optional: `checkout.sessions.retrieve` under its own name, so one object can also serve the session handlers. Without it an order with nothing
   * to pay, such as one with a 100% promotion code, is skipped as `no_payment_id`.
   */
  readonly noCostSessions?: {
    retrieve(id: string): Promise<NoCostSessionObject>;
  };
  /** Optional. `customers.retrieve`, used only when `customerMetadata` is set: the customer the object names is fetched to check its metadata. */
  readonly customers?: {
    retrieve(id: string): Promise<{
      readonly id: string;
      readonly deleted?: boolean;
      readonly metadata: Readonly<Record<string, string>> | null;
    }>;
  };
}

/** What is kept about one payment. Identifiers, a status and amounts only: no card data, no email, no address. */
export interface PaymentState {
  readonly status: string;
  readonly amount: number;
  readonly currency: string;
  readonly firebaseUid: string;
  readonly customerId?: string;
  /** The price the payment was made for, when the payment carries it. A payment made before the kit kept it has none. */
  readonly priceId?: string;
  /**
   * The quantity the kit asked for, when it is known and final. It is left out when the buyer could change the quantity at Checkout, and for a payment
   * made before the kit kept it.
   */
  readonly quantity?: number;
  /** Stripe's own `created` time, in seconds. */
  readonly created: number;
  /** The time in milliseconds when the kit started fetching this state. It orders nothing. */
  readonly observedAt: number;
  /** Stripe's short error code for a failed attempt, such as `card_declined`, or null. Always written, so a later success clears an earlier code. */
  readonly failureCode: string | null;
}

/** Where payment documents live. */
export interface PaymentStore {
  /**
   * The revision of the stored payment, or of its absence: an opaque string that every `apply` changes. Read it before the payment is fetched
   * from Stripe and give it to `apply`.
   */
  revision(paymentIntentId: string): Promise<string>;
  /**
   * Writes the state in one atomic step when the document still has the revision `expected`, else answers `conflict` and writes nothing. A
   * `succeeded` or `canceled` payment is never replaced by an unfinished state (`stale`), and replaces one whatever the revision. Fields that
   * other events set on the same document are kept.
   */
  apply(
    paymentIntentId: string,
    state: PaymentState,
    expected: string,
  ): Promise<'written' | 'conflict' | 'stale'>;
}

/** Flags that refund and dispute events set on a payment document. They only ever go up; no money is moved or decided here. */
export interface PaymentFlags {
  /** True once any amount was refunded, including a partial refund. */
  readonly refunded?: boolean;
  /** The largest refunded amount seen, in the smallest currency unit. */
  readonly amountRefunded?: number;
  /** True once Stripe reports the charge as fully refunded. */
  readonly fullyRefunded?: boolean;
  /**
   * The time in milliseconds when the kit started fetching the charge that the refund fields come from. With it the refund fields REPLACE the stored
   * ones (so a failed refund brings them back down), written only on the refund revision read before that fetch; without it they only go up.
   */
  readonly refundObservedAt?: number;
  /** True once a customer has disputed the payment. */
  readonly disputed?: boolean;
  /**
   * The dispute's status as Stripe reported it when the kit started the fetch, and that time in milliseconds. It is written only on the dispute
   * revision read before the fetch. `status` is a known Stripe status word, or null for any other.
   */
  readonly dispute?: { readonly status: string | null; readonly observedAt: number };
}

/**
 * The revisions of a document's two groups of ordered flags, each an opaque string that every write of that group changes. A refund write and a
 * dispute write do not disturb each other, and neither changes the revision of the payment or invoice itself.
 */
export interface FlagRevisions {
  readonly refund: string;
  readonly dispute: string;
}

/** Where the flags are written: on the payment document, never on a document that does not exist. */
export interface PaymentFlagStore {
  /** The flag revisions of the document, or of its absence. Read them before the charge or dispute is fetched and give them to `applyFlags`. */
  revision(paymentIntentId: string): Promise<FlagRevisions>;
  /**
   * Writes the flags on one document in one atomic step. Flags only go up, except the refund fields of a flag set with `refundObservedAt` and the
   * dispute status, which follow the latest state: such a write is made only when its group still has the revision in `expected`, else it
   * answers `conflict` and writes nothing. Resolves `missing`, writing nothing, when there is no document yet.
   */
  applyFlags(
    paymentIntentId: string,
    flags: PaymentFlags,
    expected: FlagRevisions,
  ): Promise<'written' | 'conflict' | 'missing'>;
}

/** The Charge fields the flag handlers read. */
export interface ChargeObject {
  readonly id: string;
  /** The payment this charge belongs to, when there is one. */
  readonly payment_intent: string | null;
  /** When the charge was made, in seconds: the payment's own time, which the one-week wait is counted from. */
  readonly created: number;
  readonly amount: number;
  /** The refunded amount in the smallest currency unit; it can be less than `amount` after a partial refund. */
  readonly amount_refunded: number;
  /** True only when the charge is fully refunded; a partial refund leaves it false. */
  readonly refunded: boolean;
  readonly livemode: boolean;
}

/** The Refund fields the flag handlers read. The amounts are not read from it: the charge is fetched for the current state. A refund has no live-mode flag: the mode of its charge is checked. */
export interface RefundObject {
  readonly id: string;
  /** The charge that was refunded. */
  readonly charge: string | null;
  readonly payment_intent: string | null;
  readonly status: string | null;
}

/** The Dispute fields the flag handlers read. */
export interface DisputeObject {
  readonly id: string;
  readonly charge: string;
  readonly payment_intent: string | null;
  readonly livemode: boolean;
  /** When the dispute was opened, in seconds: the one-week wait of a dispute is counted from it. */
  readonly created: number;
  /** The dispute status word, for example `needs_response`, `under_review`, `won` or `lost`. Absent: nothing is recorded about the status. */
  readonly status?: string | null;
}

/** The Stripe calls the flag handlers make. Events are never trusted for state: each object is fetched again. */
export interface FlagStripeClient {
  readonly charges: { retrieve(id: string): Promise<ChargeObject> };
  readonly disputes: { retrieve(id: string): Promise<DisputeObject> };
  readonly paymentIntents: PaymentStripeClient['paymentIntents'];
  /** Optional. Fetches a refund. Without it `refund.created`, `refund.updated`, `refund.failed` and `charge.refund.updated` are not handled. */
  readonly refunds?: { retrieve(id: string): Promise<RefundObject> };
  /**
   * Optional. Finds the invoice that a payment intent paid, or null when there is none. With it (and `invoiceFlags`) a refund or dispute on a
   * subscription invoice is recorded on the invoice document; without it such an event is skipped as `no_user_id`.
   */
  readonly invoices?: { forPayment(paymentIntentId: string): Promise<InvoiceObject | null> };
  /** Optional. `customers.retrieve`, used only when `customerMetadata` is set. */
  readonly customers?: PaymentStripeClient['customers'];
}

/** The Checkout Session fields the session handlers read. */
export interface SessionObject {
  readonly id: string;
  /** `open`, `complete` or `expired`. */
  readonly status: string | null;
  readonly mode: string;
  readonly livemode: boolean;
  /** Seconds since the epoch, set by Stripe. */
  readonly created: number;
  /** The time the session expires, in seconds since the epoch. */
  readonly expires_at: number;
  readonly metadata: Readonly<Record<string, string>> | null;
  /** The id of the session's customer, when it has one. */
  readonly customer?: string | null;
  /** The id of the subscription the session made, when it made one. */
  readonly subscription?: string | null;
  /** The id of the PaymentIntent of a payment mode session, when it has one. */
  readonly payment_intent?: string | null;
}

/** What is kept about one Checkout Session that expired. Identifiers, the mode and times only: no email, address or event body. */
export interface SessionState {
  readonly status: 'expired' | 'complete';
  readonly mode: string;
  readonly firebaseUid: string;
  readonly created: number;
  readonly expiresAt: number;
  /** The time in milliseconds when the kit started fetching this state. It orders nothing. */
  readonly observedAt: number;
}

/** Where Checkout Session documents live. */
export interface SessionStore {
  /**
   * The revision of the stored session, or of its absence: an opaque string that every `apply` changes. Read it before the session is fetched
   * from Stripe and give it to `apply`.
   */
  revision(sessionId: string): Promise<string>;
  /**
   * Writes the state in one atomic step when the document still has the revision `expected`, else answers `conflict` and writes nothing. A
   * `complete` session is never replaced by an `expired` one (`stale`), and replaces one whatever the revision.
   */
  apply(
    sessionId: string,
    state: SessionState,
    expected: string,
  ): Promise<'written' | 'conflict' | 'stale'>;
}

/** The one Stripe call the session handlers make. The event body is never trusted for state: the session is fetched again. */
export interface SessionStripeClient {
  /** Optional. `customers.retrieve`, used only when `customerMetadata` is set. */
  readonly customers?: PaymentStripeClient['customers'];
  readonly checkout: {
    readonly sessions: {
      retrieve(id: string): Promise<SessionObject>;
    };
  };
}
