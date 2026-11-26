import type { CheckoutMode } from './types.js';
import { clientMode, isModeObject } from '../mode.js';

/** Why a price cannot be sold by this kit. */
export type UnsupportedPriceCode =
  'metered_price_not_supported' | 'price_not_found' | 'live_price_refused' | 'mode_mismatch';

/** Thrown by `assertSupportedPrices`. The message is the code; `priceId` says which price. It never holds a key or a Stripe message. */
export class UnsupportedPriceError extends Error {
  readonly code: UnsupportedPriceCode;
  readonly priceId: string;
  constructor(code: UnsupportedPriceCode, priceId: string) {
    super(code);
    this.name = 'UnsupportedPriceError';
    this.code = code;
    this.priceId = priceId;
  }
}

/** The part of a Stripe price that the check reads. The catalogue client (`createCatalogueStripeClient`) fits it. */
export interface PriceSupportClient {
  readonly prices: {
    retrieve(id: string): Promise<{
      readonly livemode: boolean;
      readonly recurring: { readonly usage_type?: string } | null;
    } | null>;
  };
}

/**
 * Checks each price of the allowlist against Stripe once, so that a price the kit cannot sell is found when the app makes this call, for example at start-up, and not when
 * a customer clicks. Nothing calls it for you: without it a metered allowlist price is sent to Checkout, which does not accept the quantity, and the customer gets `upstream_error`. A metered price (usage type `metered`) is refused with `metered_price_not_supported`: Checkout takes no quantity for it and the kit
 * does not report usage. A price that Stripe does not have is `price_not_found`, and a price that is not in the mode of the client is `live_price_refused` (test key) or `mode_mismatch` (live key). A tiered price that is
 * licensed is accepted. A failed lookup rejects with the error itself. `defineCheckoutConfig` does not do this: it checks the shape of the config and calls nobody.
 */
export async function assertSupportedPrices(input: {
  readonly stripe: PriceSupportClient;
  readonly prices: Readonly<Record<string, CheckoutMode>>;
}): Promise<void> {
  const mode = clientMode(input.stripe);
  for (const priceId of Object.keys(input.prices)) {
    const price = await input.stripe.prices.retrieve(priceId);
    if (price === null) throw new UnsupportedPriceError('price_not_found', priceId);
    if (!isModeObject(price.livemode, mode)) {
      const code = mode === 'test' ? 'live_price_refused' : 'mode_mismatch';
      throw new UnsupportedPriceError(code, priceId);
    }
    if (price.recurring?.usage_type === 'metered') {
      throw new UnsupportedPriceError('metered_price_not_supported', priceId);
    }
  }
}
