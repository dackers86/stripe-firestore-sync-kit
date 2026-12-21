/** The parameters sent to Stripe to create a billing portal session. Every value is built by the kit from its own config and its own store. */
export interface PortalSessionParams {
  /** The Stripe customer mapped to the signed-in user. */
  readonly customer: string;
  /** Where the portal sends the customer back to. Always an entry of the allowlist. */
  readonly return_url: string;
  /** Optional: the portal configuration to use, from the kit's config only. Without it Stripe uses the default configuration. */
  readonly configuration?: string;
}

/**
 * The one Stripe call the portal function makes, as a small interface. The real client (see `createPortalStripeClient`) and the fakes in the
 * tests both fit it, so no test needs a key or a network.
 */
export interface PortalStripeClient {
  /** Optional. Says whether Stripe reports the customer as deleted; without it the portal answers `upstream_error` for one. */
  readonly customers?: {
    retrieve(id: string): Promise<{ readonly deleted: boolean }>;
  };
  readonly billingPortal: {
    readonly sessions: {
      create(
        params: PortalSessionParams,
      ): Promise<{ readonly id: string; readonly url: string | null; readonly livemode: boolean }>;
    };
  };
}

/** Where the user-id to Stripe-customer mapping is read from. The portal function only reads it: it never creates a customer. */
export interface PortalCustomerStore {
  get(uid: string): Promise<string | undefined>;
}
