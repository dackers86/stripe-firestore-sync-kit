/** The part of a Stripe price that the payment sheet function reads. The real client (see `createPaymentSheetStripeClient`) and the test fakes both fit it. */
export interface PaymentSheetPrice {
  readonly id: string;
  readonly active: boolean;
  readonly livemode: boolean;
  /** Lower-case ISO currency code, as Stripe keeps it. */
  readonly currency: string;
  /** The amount in the smallest currency unit, or null for a price that has no fixed amount. */
  readonly unit_amount: number | null;
  /** Null for a one-off price. */
  readonly recurring: object | null;
  /** Set when the price divides the quantity before multiplying, such as a price per pack. The payment sheet refuses it. */
  readonly transform_quantity?: { readonly divide_by: number; readonly round: string } | null;
}

/** The parameters sent to Stripe to create the payment intent. Every value is built by the kit from its own config, its own store and the Stripe price. */
export interface PaymentSheetIntentParams {
  readonly amount: number;
  readonly currency: string;
  /** The Stripe customer mapped to the signed-in user. */
  readonly customer: string;
  readonly automatic_payment_methods: { readonly enabled: true };
  /** Carries the user id, written by the server only, so later payment events carry it. */
  readonly metadata: Readonly<Record<string, string>>;
}

/**
 * The Stripe calls the payment sheet function makes, as a small interface. The real client (see `createPaymentSheetStripeClient`) and the fakes in
 * the tests both fit it, so no test needs a key or a network.
 */
export interface PaymentSheetStripeClient {
  readonly customers: {
    create(
      params: { readonly metadata: Readonly<Record<string, string>> },
      options: { readonly idempotencyKey: string },
    ): Promise<{ readonly id: string }>;
    /**
     * Optional. Says whether Stripe reports the customer as deleted; without it a deleted customer is not replaced. With `update`, it also shows whether a
     * customer has an email before the kit sets one: `email` is the address the customer holds now, or null or missing when it has none.
     */
    retrieve?(id: string): Promise<{ readonly deleted: boolean; readonly email?: string | null }>;
    /** Optional. Sets the email of a customer (Stripe's update a customer call). Without it, or without `retrieve`, the kit sets no email. */
    update?(id: string, params: { readonly email: string }): Promise<unknown>;
    /** Optional. Finds the customer the kit made for a user by its metadata when Stripe refuses to make it again; without it that refusal stays. */
    search?(params: { readonly query: string; readonly limit: number }): Promise<{
      readonly customers: readonly {
        readonly id: string;
        readonly metadata: Readonly<Record<string, string>> | null;
      }[];
      readonly hasMore: boolean;
    }>;
  };
  readonly prices: {
    /** Resolves null when Stripe has no such price. */
    retrieve(id: string): Promise<PaymentSheetPrice | null>;
  };
  readonly ephemeralKeys: {
    create(
      params: { readonly customer: string },
      options: { readonly apiVersion: string },
    ): Promise<{ readonly secret: string | undefined; readonly livemode: boolean }>;
  };
  readonly paymentIntents: {
    create(
      params: PaymentSheetIntentParams,
      options: { readonly idempotencyKey: string },
    ): Promise<{
      readonly id: string;
      readonly client_secret: string | null;
      readonly livemode: boolean;
    }>;
    /** Optional. The status the intent has now: a repeated idempotency key answers with the first response, not with this. */
    retrieve?(id: string): Promise<{ readonly status: string }>;
  };
}
