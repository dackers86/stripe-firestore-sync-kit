/** The Product fields the kit reads from Stripe. A real `stripe.products.retrieve` result has all of them. */
export interface ProductObject {
  readonly id: string;
  readonly name: string;
  readonly active: boolean;
  readonly description: string | null;
  /** The id of the default price, or null. */
  readonly default_price: string | null;
  /** The urls of the product's images, as Stripe sends them. Optional: a client that does not copy them is still accepted. */
  readonly images?: readonly string[];
  /** The product's metadata. Only the keys listed with `publicMetadataKeys` of the display catalogue are kept. */
  readonly metadata?: Readonly<Record<string, string>>;
  readonly livemode: boolean;
  /** Seconds since the epoch, set by Stripe. */
  readonly created: number;
}

/** The Price fields the kit reads from Stripe. */
export interface PriceObject {
  readonly id: string;
  /** The id of the product the price belongs to. */
  readonly product: string;
  readonly active: boolean;
  readonly currency: string;
  /** In the smallest currency unit; null for a price that is not per unit. */
  readonly unit_amount: number | null;
  /** `one_time` or `recurring`. */
  readonly type: string;
  readonly recurring: {
    readonly interval: string;
    readonly interval_count: number;
    /** `licensed` (charged by quantity) or `metered` (charged by reported usage). */
    readonly usage_type?: string;
  } | null;
  /** `per_unit` or `tiered`. */
  readonly billing_scheme?: string;
  /** `graduated` or `volume` for a tiered price, else null. */
  readonly tiers_mode?: string | null;
  /** The tiers of a tiered price; Stripe sends them only when asked to expand them. */
  readonly tiers?: readonly PriceTierObject[];
  /** The amounts in the currencies of a price with currency options; Stripe sends them only when asked to expand them. */
  readonly currency_options?: Readonly<Record<string, { readonly unit_amount: number | null }>>;
  /** A price that charges per group of units: the quantity is divided by `divide_by` and rounded `up` or `down`. Null or missing when there is none. */
  readonly transform_quantity?: { readonly divide_by: number; readonly round: string } | null;
  /** `inclusive`, `exclusive` or `unspecified`: whether the amount includes tax. */
  readonly tax_behavior?: string | null;
  readonly lookup_key: string | null;
  readonly livemode: boolean;
  readonly created: number;
}

/** One tier of a tiered price as Stripe sends it. `up_to` is null for the last tier. */
export interface PriceTierObject {
  readonly up_to: number | null;
  readonly unit_amount: number | null;
  readonly flat_amount: number | null;
}

/** One tier as the kit keeps it, in the smallest currency unit. */
export interface PriceTier {
  readonly upTo: number | null;
  readonly unitAmount: number | null;
  readonly flatAmount: number | null;
}

/** What is kept about one product. Public catalogue text and identifiers, and no metadata except the keys listed for the display. */
export interface ProductState {
  readonly name: string;
  readonly active: boolean;
  readonly description: string | null;
  readonly defaultPriceId: string | null;
  /** The product's image urls for display: https urls only, at most 8, each at most 2048 characters. */
  readonly images: readonly string[];
  /** The metadata of the listed keys; null when no key is listed or the product has none of them. */
  readonly metadata?: Readonly<Record<string, string>> | null;
  readonly created: number;
  /** True once Stripe no longer has the product. A deleted product never comes back. */
  readonly deleted: boolean;
  /** The time in milliseconds when the kit started fetching this state. It is kept for reading; a write is ordered by the record's revision, not by this time. */
  readonly observedAt: number;
}

/** What is kept about one price. */
export interface PriceState {
  readonly productId: string;
  readonly active: boolean;
  readonly currency: string;
  readonly unitAmount: number | null;
  /** The amount in each currency the price can be paid in, keyed by currency code; null when Stripe sent none. A tiered amount is null. */
  readonly currencyOptions?: Readonly<
    Record<string, { readonly unitAmount: number | null }>
  > | null;
  /**
   * The quantity transformation of a price that charges per group of units, so a price of 10 per 5 is not 10 each; null when there is none. A record written
   * before the kit kept it lacks the field until the price is synced again.
   */
  readonly transformQuantity?: { readonly divideBy: number; readonly round: string } | null;
  /**
   * `inclusive`, `exclusive` or `unspecified`; null when Stripe did not say. A record written before the kit kept it lacks the field until the price is
   * synced again.
   */
  readonly taxBehavior?: string | null;
  readonly type: string;
  readonly interval: string | null;
  readonly intervalCount: number | null;
  /** `per_unit` or `tiered`; null when Stripe did not say. */
  readonly billingScheme: string | null;
  /** `licensed` or `metered` for a recurring price, else null. */
  readonly usageType: string | null;
  /** `graduated` or `volume` for a tiered price, else null. */
  readonly tiersMode: string | null;
  /** The tiers of a tiered price, for display; null when there are none. */
  readonly tiers: readonly PriceTier[] | null;
  readonly lookupKey: string | null;
  readonly created: number;
  readonly deleted: boolean;
  readonly observedAt: number;
}

/** Marks a product or price that Stripe no longer has: it stays in the catalogue as inactive and deleted. */
export interface Tombstone {
  readonly active: false;
  readonly deleted: true;
  readonly observedAt: number;
}

/** Where the catalogue lives: one document per product and one per price. */
export interface CatalogueStore {
  /** The revision of the stored product, or `absent` when there is none. Read it before fetching the product from Stripe. */
  productRevision(id: string): Promise<string>;
  /**
   * Writes the state only when the stored product still has the revision `expected`, read before the fetch that produced the state, so no clock is
   * compared. Resolves `written`; `stale` when the product is already deleted and the state is not; or `conflict` when the product changed meanwhile,
   * and the handler fetches again. A tombstone replaces a product that is not deleted whatever its revision.
   */
  applyProduct(
    id: string,
    state: ProductState | Tombstone,
    expected: string,
  ): Promise<'written' | 'stale' | 'conflict'>;
  /** The revision of the stored price, or `absent` when there is none. */
  priceRevision(id: string): Promise<string>;
  /** The same for a price: `written`, `stale` (the price is already deleted) or `conflict`. */
  applyPrice(
    id: string,
    state: PriceState | Tombstone,
    expected: string,
  ): Promise<'written' | 'stale' | 'conflict'>;
  getProduct(id: string): Promise<Readonly<Record<string, unknown>> | undefined>;
  getPrice(id: string): Promise<Readonly<Record<string, unknown>> | undefined>;
  /**
   * Optional. The ids of the stored products and prices that are active and not deleted, at most `limit` of each. `syncCatalogue` needs it for its `reconcile`
   * option; the Firestore store has it.
   */
  listActive?(limit: number): Promise<{
    readonly products: readonly string[];
    readonly prices: readonly string[];
  }>;
}

/** The two Stripe calls the event handlers make. The event is never trusted for state: each object is fetched again. Null means Stripe no longer has it. */
export interface CatalogueStripeClient {
  readonly products: { retrieve(id: string): Promise<ProductObject | null> };
  readonly prices: { retrieve(id: string): Promise<PriceObject | null> };
}

/** One page of a Stripe list. */
export interface ListPage<T> {
  readonly data: readonly T[];
  readonly has_more: boolean;
}

/** The parameters of a catalogue list call. Stripe accepts a limit of 1 to 100. */
export interface CatalogueListParams {
  readonly active: true;
  readonly limit: number;
  readonly starting_after?: string;
  /** Only the prices of this product. The display refresh uses it; the one-off sync does not. */
  readonly product?: string;
}

/** The two list calls the one-off sync makes: active products and active prices, a page at a time. */
export interface CatalogueListApi {
  readonly products: { list(params: CatalogueListParams): Promise<ListPage<ProductObject>> };
  readonly prices: { list(params: CatalogueListParams): Promise<ListPage<PriceObject>> };
}
