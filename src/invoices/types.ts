/**
 * The Invoice fields the kit reads from Stripe, in a flat shape. The real client (see `createInvoiceStripeClient`) takes the
 * subscription id and the subscription metadata snapshot from `parent.subscription_details`, where the current API puts them.
 */
export interface InvoiceObject {
  readonly id: string;
  readonly status: string | null;
  readonly amount_due: number;
  readonly amount_paid: number;
  readonly currency: string;
  readonly livemode: boolean;
  /** Seconds since the epoch, set by Stripe. */
  readonly created: number;
  readonly customer: string | null;
  /** The subscription that generated the invoice, when there is one. */
  readonly subscription: string | null;
  /** The subscription's metadata as it was when the invoice was finalised. The user id comes from here. */
  readonly subscription_metadata: Readonly<Record<string, string>> | null;
}

/** The one Stripe call the invoice handlers make. The event body is never trusted for state: the object is fetched again. */
export interface InvoiceStripeClient {
  readonly invoices: {
    retrieve(id: string): Promise<InvoiceObject>;
    /**
     * Previews the next invoice of a subscription (Stripe's create-preview call: nothing is created or charged). Optional: without it, the
     * `invoice.upcoming` event is not handled, because that event carries no invoice that could be fetched by id.
     */
    createPreview?(params: { subscription: string }): Promise<InvoiceObject>;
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

/** What is kept about one invoice, or, under an `upcoming_` id with status `upcoming`, about the preview of a subscription's next invoice. Identifiers, a status and amounts only: no card data, email, address or invoice link. */
export interface InvoiceState {
  readonly status: string;
  readonly amountDue: number;
  readonly amountPaid: number;
  readonly currency: string;
  readonly firebaseUid: string;
  readonly customerId?: string;
  /** The subscription this invoice belongs to. A reference only: subscription state is kept elsewhere. */
  readonly subscriptionId?: string;
  /** True when `invoice.payment_action_required` was the last event to set it and the invoice was still `open` when fetched (the customer has to authenticate the payment); an `invoice.payment_failed` on an open invoice leaves it as it was, and any other event sets it to false. */
  readonly paymentActionRequired: boolean;
  /**
   * Optional. When true, the store keeps the flag it already holds for this invoice and ignores `paymentActionRequired` (a first write still stores it). The kit sets
   * it for `invoice.payment_failed` on an invoice that is still `open`, which says nothing about whether the customer's action is still waiting. A store that ignores
   * this field stores `paymentActionRequired` as before.
   */
  readonly keepPaymentAction?: boolean;
  /** Stripe's own `created` time, in seconds. */
  readonly created: number;
  /** The time in milliseconds when the kit started fetching this state. It orders nothing. */
  readonly observedAt: number;
}

/** Where invoice documents live. */
export interface InvoiceStore {
  /**
   * The revision of the stored invoice, or of its absence: an opaque string that every `apply` changes. Read it before the invoice is fetched
   * from Stripe and give it to `apply`.
   */
  revision(invoiceId: string): Promise<string>;
  /**
   * Writes the state in one atomic step when the document still has the revision `expected`, else answers `conflict` and writes nothing. A
   * `paid` or `void` invoice is never replaced by an unfinished state (`stale`), and replaces one whatever the revision. Fields that other code
   * sets on the same document are kept.
   */
  apply(
    invoiceId: string,
    state: InvoiceState,
    expected: string,
  ): Promise<'written' | 'conflict' | 'stale'>;
  /**
   * Deletes a stored preview (status `upcoming`) in one atomic step when the document still has the revision `expected`, else answers
   * `conflict` and deletes nothing. Answers `absent` when no document is stored, and `stale` for a document that is not a preview, which it
   * leaves alone. Optional: without it, a preview that no longer applies stays stored.
   */
  removePreview?(
    invoiceId: string,
    expected: string,
  ): Promise<'removed' | 'conflict' | 'absent' | 'stale'>;
}
