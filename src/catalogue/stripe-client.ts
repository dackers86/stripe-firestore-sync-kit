import Stripe from 'stripe';
import { STRIPE_API_VERSION } from '../checkout/stripe-client.js';
import { HANDLER_STRIPE_TIMEOUT_MS } from '../stripe-timeout.js';
import { assertStripeApiKey, withKeyMode, type KeyedStripeClient } from '../api-key.js';
import type {
  CatalogueListApi,
  CatalogueStripeClient,
  PriceObject,
  ProductObject,
} from './types.js';

const idOf = (value: string | { readonly id: string } | null | undefined): string | null =>
  typeof value === 'string' ? value : (value?.id ?? null);

/** Copies the fields the kit reads from a product. A deleted product, which Stripe may return in place of a product, is `null`. */
export function toProductObject(
  product: Stripe.Product | Stripe.DeletedProduct,
): ProductObject | null {
  if ('deleted' in product) return null;
  const live = product;
  return {
    id: live.id,
    name: live.name,
    active: live.active,
    description: live.description,
    default_price: idOf(live.default_price),
    images: [...live.images],
    metadata: { ...live.metadata },
    livemode: live.livemode,
    created: live.created,
  };
}

/** Copies the fields the kit reads from a price. */
export function toPriceObject(price: Stripe.Price): PriceObject {
  return {
    id: price.id,
    product: idOf(price.product) ?? '',
    active: price.active,
    currency: price.currency,
    unit_amount: price.unit_amount,
    type: price.type,
    recurring:
      price.recurring === null
        ? null
        : {
            interval: price.recurring.interval,
            interval_count: price.recurring.interval_count,
            usage_type: price.recurring.usage_type,
          },
    billing_scheme: price.billing_scheme,
    tax_behavior: price.tax_behavior,
    tiers_mode: price.tiers_mode,
    transform_quantity:
      price.transform_quantity == null
        ? null
        : { divide_by: price.transform_quantity.divide_by, round: price.transform_quantity.round },
    ...(price.tiers === undefined
      ? {}
      : {
          tiers: price.tiers.map((tier) => ({
            up_to: tier.up_to,
            unit_amount: tier.unit_amount,
            flat_amount: tier.flat_amount,
          })),
        }),
    ...(price.currency_options === undefined
      ? {}
      : {
          currency_options: Object.fromEntries(
            Object.entries(price.currency_options).map(([code, option]) => [
              code,
              { unit_amount: option.unit_amount },
            ]),
          ),
        }),
    lookup_key: price.lookup_key,
    livemode: price.livemode,
    created: price.created,
  };
}

/** True for the error Stripe gives when an object does not exist (`resource_missing`). */
export function isMissing(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'resource_missing'
  );
}

/**
 * The Stripe client for the catalogue: the retrieve calls of the event handlers and the list calls of the one-off sync. A secret or
 * restricted key of test or live mode is accepted and sets the client's `mode`; anything else throws before a client exists, and
 * the message never contains the value. No request is made here. An object that no longer exists (a deleted product, or a
 * `resource_missing` error) is reported as `null`. Only the fields the kit reads are copied out.
 */
export function createCatalogueStripeClient(
  secretKey: unknown,
): CatalogueStripeClient & CatalogueListApi & KeyedStripeClient {
  assertStripeApiKey(secretKey);
  const stripe = new Stripe(secretKey, {
    apiVersion: STRIPE_API_VERSION,
    maxNetworkRetries: 2,
    timeout: HANDLER_STRIPE_TIMEOUT_MS,
  });
  return withKeyMode(secretKey, {
    products: {
      async retrieve(id) {
        try {
          return toProductObject(await stripe.products.retrieve(id));
        } catch (error) {
          if (isMissing(error)) return null;
          throw error;
        }
      },
      async list(params) {
        const page = await stripe.products.list(params);
        return {
          data: page.data.flatMap((p) => toProductObject(p) ?? []),
          has_more: page.has_more,
        };
      },
    },
    prices: {
      async retrieve(id) {
        try {
          return toPriceObject(
            await stripe.prices.retrieve(id, { expand: ['tiers', 'currency_options'] }),
          );
        } catch (error) {
          if (isMissing(error)) return null;
          throw error;
        }
      },
      async list(params) {
        const page = await stripe.prices.list({
          ...params,
          expand: ['data.tiers', 'data.currency_options'],
        });
        return { data: page.data.map(toPriceObject), has_more: page.has_more };
      },
    },
  });
}
