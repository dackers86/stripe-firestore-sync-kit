import type { StripeClient } from '../checkout/types.js';

/** The fields of a Stripe address that the subscription sheet function reads, and only with automatic tax on. */
export interface SubscriptionSheetAddress {
  readonly line1?: string | null;
  readonly line2?: string | null;
  readonly city?: string | null;
  readonly state?: string | null;
  readonly postal_code?: string | null;
  readonly country?: string | null;
}

/** The part of a Stripe price that the subscription sheet function reads. */
export interface SubscriptionSheetPrice {
  readonly id: string;
  readonly active: boolean;
  readonly livemode: boolean;
  /** Null for a one-off price. */
  readonly recurring: { readonly usage_type?: string } | null;
}

/**
 * A subscription as the function reads it, with what it needs from the expanded answer already copied out: the client secret of the first invoice's
 * payment intent (null when the invoice has none, for example a free first invoice) and the client secret of the pending setup intent (null when there is none).
 */
export interface SubscriptionSheetSubscription {
  readonly id: string;
  readonly status: string;
  readonly livemode: boolean;
  /** Who and what the subscription is for, so the function reuses only its own user's subscription to the price it was asked for. */
  readonly customerId: string | null;
  readonly priceIds: readonly string[];
  /** The user id in the subscription's metadata, which the function and Checkout write. */
  readonly firebaseUid: string | null;
  readonly invoiceClientSecret: string | null;
  readonly setupClientSecret: string | null;
  /** Set on the answer of `create` only: true when Stripe answered a repeated request with the subscription of the first one, so another call holds it too. */
  readonly replayed?: boolean;
}

/** The parameters sent to Stripe to create the subscription. Every value is built by the kit from its own config, its own stores and the Stripe price. */
export interface SubscriptionSheetCreateParams {
  /** The Stripe customer mapped to the signed-in user. */
  readonly customer: string;
  readonly items: readonly { readonly price: string; readonly quantity: number }[];
  readonly payment_behavior: 'default_incomplete';
  readonly payment_settings: { readonly save_default_payment_method: 'on_subscription' };
  /** Carries the user id, written by the server only, so later subscription events carry it. */
  readonly metadata: Readonly<Record<string, string>>;
  /** Only when the config turns automatic tax on. */
  readonly automatic_tax?: { readonly enabled: true };
  /** Only for a price with a trial that this user has not had. */
  readonly trial_period_days?: number;
  /** Sent with a trial: Stripe cancels the subscription if the trial ends with no payment method. */
  readonly trial_settings?: {
    readonly end_behavior: { readonly missing_payment_method: 'cancel' };
  };
}

/**
 * The Stripe calls the subscription sheet function makes, as a small interface. The real client (see `createSubscriptionSheetStripeClient`) and the fakes in the
 * tests both fit it, so no test needs a key or a network.
 */
export interface SubscriptionSheetStripeClient {
  readonly customers: {
    create(
      params: { readonly metadata: Readonly<Record<string, string>> },
      options: { readonly idempotencyKey: string },
    ): Promise<{ readonly id: string }>;
    /**
     * Optional. Says whether Stripe reports the customer as deleted; without it a deleted customer is not replaced. With `update`, it also shows whether a
     * customer has an email before the kit sets one: `email` is the address the customer holds now, or null or missing when it has none.
     */
    retrieve?(id: string): Promise<{
      readonly deleted: boolean;
      readonly email?: string | null;
      /** The billing and shipping addresses. With `automaticTax` the idempotency key of the create call follows them; a client of your own copies them here. */
      readonly address?: SubscriptionSheetAddress | null;
      readonly shippingAddress?: SubscriptionSheetAddress | null;
    }>;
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
    retrieve(id: string): Promise<SubscriptionSheetPrice | null>;
  };
  readonly ephemeralKeys: {
    create(
      params: { readonly customer: string },
      options: { readonly apiVersion: string },
    ): Promise<{ readonly secret: string | undefined; readonly livemode: boolean }>;
  };
  /** The customer's Checkout Sessions: an open one for the price is expired, so that it cannot be paid beside the sheet's subscription. */
  readonly checkout: {
    readonly sessions: Pick<StripeClient['checkout']['sessions'], 'list' | 'expire' | 'update'>;
  };
  readonly subscriptions: {
    /** All the customer's subscriptions to this price, in any status, newest first, every page. */
    list(params: {
      readonly customer: string;
      readonly price: string;
    }): Promise<readonly { readonly id: string; readonly status: string }[]>;
    /** One subscription with its client secrets expanded. Resolves null when Stripe has no such subscription. */
    retrieve(id: string): Promise<SubscriptionSheetSubscription | null>;
    create(
      params: SubscriptionSheetCreateParams,
      options: { readonly idempotencyKey: string },
    ): Promise<SubscriptionSheetSubscription>;
    /**
     * Optional. Ends a subscription that waits for its first payment, and rejects when that payment has been started or the subscription no longer waits.
     * With it, a call that made a subscription while another price of the group waits for its payment ends its own and answers `payment_pending`, so the
     * next try is not blocked; without it, its own stays until Stripe expires it.
     */
    cancelUnpaid?(id: string): Promise<void>;
    /**
     * Optional. Cancels a trialing subscription on whose setup nothing has been started, and rejects for any other. With it, a call that made a trial
     * subscription while another price of the group waits for its payment ends its own and gives the trial back; without it, the trial subscription stays.
     */
    cancelTrial?(id: string): Promise<void>;
  };
}
