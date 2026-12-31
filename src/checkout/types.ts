/** The two Checkout modes this kit creates. Which one applies is decided by the allowlisted price, never by the caller. */
export type CheckoutMode = 'payment' | 'subscription';

/** The parameters sent to Stripe to create a hosted Checkout Session. Every value is built by the kit from its own config. */
export interface CheckoutSessionParams {
  readonly mode: CheckoutMode;
  /** The Stripe customer mapped to the signed-in user. */
  readonly customer: string;
  readonly line_items: readonly {
    readonly price: string;
    readonly quantity: number;
    /** Tax rate ids from the kit's own configuration; absent when the price has none. */
    readonly tax_rates?: readonly string[];
    /** Per price option: the buyer may change the quantity between these limits. */
    readonly adjustable_quantity?: {
      readonly enabled: true;
      readonly minimum?: number;
      readonly maximum?: number;
    };
  }[];
  /** The hosted page only. */
  readonly success_url?: string;
  readonly cancel_url?: string;
  /** Embedded Checkout only. */
  readonly ui_mode?: 'embedded_page';
  readonly return_url?: string;
  /** When the session expires, in seconds since 1970; absent for Stripe's default of 24 hours. */
  readonly expires_at?: number;
  /** Carries the user id, written by the server only. */
  readonly metadata: Readonly<Record<string, string>>;
  /** Payment mode: the same metadata on the payment, so later events carry the user id. */
  readonly payment_intent_data?: { readonly metadata: Readonly<Record<string, string>> };
  /** Subscription mode: the same metadata on the subscription, and the trial length in days when the price has a trial the user has not had yet. */
  readonly subscription_data?: {
    readonly metadata: Readonly<Record<string, string>>;
    readonly trial_period_days?: number;
    readonly trial_settings?: {
      readonly end_behavior: { readonly missing_payment_method: 'cancel' | 'pause' };
    };
  };
  /** A trial without a card: Checkout asks for a payment method only if something is due now. */
  readonly payment_method_collection?: 'if_required';
  /** Tax ID collection at Checkout, set from the kit's own configuration only. */
  readonly tax_id_collection?: {
    readonly enabled: true;
    readonly required: 'if_supported' | 'never';
  };
  /** Per price option: Checkout calculates tax automatically. */
  readonly automatic_tax?: { readonly enabled: true };
  /** Per price option: lets customers redeem promotion codes. */
  readonly allow_promotion_codes?: true;
  /** Payment mode, per price option: Checkout makes an invoice for the payment. */
  readonly invoice_creation?: {
    readonly enabled: true;
    readonly invoice_data: { readonly metadata: Readonly<Record<string, string>> };
  };
  /** Per price option: the one discount the server chose for the price. */
  readonly discounts?: readonly (
    { readonly coupon: string } | { readonly promotion_code: string }
  )[];
  /** Per price option: whether Checkout always collects the billing address. */
  readonly billing_address_collection?: 'auto' | 'required';
  /**
   * What Checkout may update on the existing customer with details from the session: the address for `saveAddressToCustomer`,
   * `automaticTax` and tax ID collection, and the name for tax ID collection.
   */
  readonly customer_update?: { readonly address?: 'auto'; readonly name?: 'auto' };
}

/** What the kit reads of a Checkout Session of a customer. */
export interface CheckoutSessionSummary {
  readonly id: string;
  /** `open`, `complete` or `expired`. */
  readonly status: string | null;
  /** The page of an open session. */
  readonly url: string | null;
  /** The client secret of an open embedded session. */
  readonly client_secret?: string | null;
  readonly livemode: boolean;
  /** Seconds since the epoch. */
  readonly created: number;
  readonly metadata: Readonly<Record<string, string>> | null;
  /** The subscription a completed session started. */
  readonly subscription: string | null;
  /** `payment`, `subscription` or `setup`. A client that does not say is read as a session that is not of payment mode. */
  readonly mode?: string;
}

/**
 * The Stripe calls the kit makes, as a small interface. The real client (see `createStripeClient`) and the fakes in
 * the tests both fit it, so no test needs a key or a network.
 */
export interface StripeClient {
  /** All subscriptions of a customer to one price, in any status. Checkout reads them to refuse a second subscription to the same price. */
  readonly subscriptions: {
    list(params: {
      readonly customer: string;
      readonly price: string;
    }): Promise<readonly { readonly id: string; readonly status: string }[]>;
    /**
     * Optional. Reads a subscription that waits for its first payment: when it was made (seconds since 1970) and the status of the payment of its first
     * invoice (Stripe's payment intent status), or null when there is none. Used only with `cancelAbandonedAfterMinutes`.
     */
    firstPayment?(
      id: string,
    ): Promise<{ readonly created: number; readonly paymentStatus: string | null }>;
    /**
     * Optional. Ends a subscription whose first payment was never started by voiding its first invoice, which makes the subscription `incomplete_expired`. It first reads the payment again and refuses unless it is still `requires_payment_method`. Used only with `cancelAbandonedAfterMinutes`.
     */
    cancelUnpaid?(id: string): Promise<void>;
  };
  readonly customers: {
    create(
      params: {
        readonly metadata: Readonly<Record<string, string>>;
        readonly email?: string;
      },
      options: { readonly idempotencyKey: string },
    ): Promise<{ readonly id: string }>;
    /**
     * Optional. Used to confirm that a stored customer was deleted before it is replaced, and, with `update`, to see whether a customer has an email before
     * the kit sets one. `email` is the address the customer holds now, or null or missing when it has none.
     */
    retrieve?(id: string): Promise<{ readonly deleted: boolean; readonly email?: string | null }>;
    /** Optional. Sets the email of a customer (Stripe's update a customer call). Without it, or without `retrieve`, the kit sets no email. */
    update?(id: string, params: { readonly email: string }): Promise<unknown>;
    /**
     * Optional. Searches customers by metadata (Stripe's search API). Used only to find the customer the kit itself made for a user when Stripe refuses
     * to make it again; without it, that refusal stays. Resolves at most `limit` customers and whether there are more.
     */
    search?(params: { readonly query: string; readonly limit: number }): Promise<{
      readonly customers: readonly {
        readonly id: string;
        readonly metadata: Readonly<Record<string, string>> | null;
      }[];
      readonly hasMore: boolean;
    }>;
  };
  readonly checkout: {
    readonly sessions: {
      create(
        params: CheckoutSessionParams,
        options?: { readonly idempotencyKey: string },
      ): Promise<{
        readonly id: string;
        readonly url: string | null;
        readonly client_secret?: string | null;
        readonly livemode: boolean;
      }>;
      /**
       * The sessions of a customer, in any status, every page; with `created`, only those made at or after that time (whole seconds).
       * Needed to sell a subscription.
       */
      list(params: {
        readonly customer: string;
        readonly created?: { readonly gte: number };
      }): Promise<readonly CheckoutSessionSummary[]>;
      /** Expires an open session; rejects for any other. Needed to sell a subscription. */
      expire(id: string): Promise<unknown>;
      /** Changes the metadata of a session; an empty value removes a key. Needed to sell a subscription. */
      update(
        id: string,
        params: { readonly metadata: Readonly<Record<string, string>> },
      ): Promise<unknown>;
    };
  };
}

/**
 * Where the user-id to Stripe-customer mapping lives. The kit trusts this table, never anything the caller sends.
 * A Firestore store writes one document per user id; the in-memory store is for tests.
 */
export interface CustomerStore {
  get(uid: string): Promise<string | undefined>;
  /**
   * Records `customerId` for `uid` unless a customer is already recorded, and resolves the customer id that is recorded
   * afterwards (the existing one when another call was first). The first writer wins.
   */
  putIfAbsent(uid: string, customerId: string): Promise<string>;
  /**
   * Optional. Records `newId` for `uid` only while `oldId` is still recorded, and resolves the id recorded afterwards, or
   * undefined when there is none. Without it a customer that was deleted in Stripe is not replaced.
   */
  replace?(uid: string, oldId: string, newId: string): Promise<string | undefined>;
}

/** A customer store that can also forget a user's mapping. Both stores in the kit are. */
export interface RemovableCustomerStore extends CustomerStore {
  /** Removes the mapping of `uid`. Resolves true when there was one and false when there was none, so a repeat is harmless. Stripe is not touched. */
  remove(uid: string): Promise<boolean>;
}

/** A customer store that can list all its mappings, in a fixed order. Both stores in the kit can. */
export interface ListableCustomerStore {
  /**
   * Every mapping, in a fixed order, read in pages by the store. A mapping added or removed while the listing runs may or may not appear in it.
   * Each mapping carries a `cursor`, a value only the store understands (for the Firestore store, the document id; not the user id). With `startAfter` set to the cursor of
   * a mapping, only the mappings after it in the same order are listed, so a long listing can be resumed.
   */
  listMappings(options?: {
    readonly startAfter?: string;
  }): AsyncIterable<{ readonly uid: string; readonly customerId: string; readonly cursor: string }>;
}

/**
 * Where a price that is not on the allowlist can still be found: a synced catalogue. `lookup` resolves the Checkout mode of a price that may
 * be sold, or undefined for one that may not. It is read only; the allowlist wins and is never overridden.
 */
export interface PriceCatalogue {
  /** The mode, `unsupported` for a price that exists but that Checkout cannot sell here (a metered price), or undefined for one that may not be sold. */
  lookup(priceId: string): Promise<CheckoutMode | 'unsupported' | undefined>;
}

/**
 * Where the kit remembers which user has been offered the trial of which price. `claim` resolves true for the first call for a user and a price and false
 * for every later one, so a user gets one trial per price, and records `claimId`, which the caller made for this claim. `releaseClaim` frees the claim
 * with that id and no other, so that a session that could not be created, or that expired unused, does not use up the trial, and a late or repeated
 * release cannot free a claim made since. With `undefined` it frees only a claim stored without an id, by an earlier version of the kit.
 */
export interface TrialStore {
  claim(uid: string, priceId: string, claimId: string): Promise<boolean>;
  releaseClaim(uid: string, priceId: string, claimId: string | undefined): Promise<void>;
}
