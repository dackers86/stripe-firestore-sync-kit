import type { PriceObject, PriceState, ProductObject, ProductState } from './types.js';

const NAME_MAX = 200;
const DESCRIPTION_MAX = 500;
const IMAGES_MAX = 8;
const IMAGE_URL_MAX = 2048;
const METADATA_VALUE_MAX = 500;

/** The image urls the kit keeps for display: https urls only, no credentials, at most `IMAGES_MAX`, each at most `IMAGE_URL_MAX` characters. */
function imageUrls(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value as unknown[]) {
    if (typeof item !== 'string' || item.length > IMAGE_URL_MAX) continue;
    try {
      const url = new URL(item);
      if (url.protocol === 'https:' && url.username === '' && url.password === '') out.push(item);
    } catch {
      /* not a url: left out */
    }
    if (out.length === IMAGES_MAX) break;
  }
  return out;
}

/** Plain catalogue text: control characters become spaces, runs of white space collapse, and the text is cut to `max`. */
function text(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const spaced = Array.from(value, (ch) => {
    const code = ch.codePointAt(0) ?? 0;
    return code < 32 || (code >= 127 && code <= 159) ? ' ' : ch;
  }).join('');
  const plain = spaced.replace(/\s+/g, ' ').trim();
  return plain.length > max ? plain.slice(0, max) : plain;
}

/** The entries of `value` whose key is listed in `keys`, as plain text; null when there is none. Nothing is listed by default. */
export function listedMetadata(
  value: unknown,
  keys: readonly string[],
): Record<string, string> | null {
  if (typeof value !== 'object' || value === null) return null;
  const source = value as Record<string, unknown>;
  const entries = keys
    .filter((key) => Object.hasOwn(source, key))
    .map((key) => [key, text(source[key], METADATA_VALUE_MAX)] as const)
    .filter(([, entry]) => entry !== '');
  return entries.length === 0 ? null : Object.fromEntries(entries);
}

/** The part of a fetched product the kit keeps. Of its metadata only the keys in `metadataKeys` are kept. */
export function productState(
  product: ProductObject,
  observedAt: number,
  metadataKeys: readonly string[] = [],
): ProductState {
  const description = text(product.description, DESCRIPTION_MAX);
  return {
    name: text(product.name, NAME_MAX),
    active: product.active,
    description: description === '' ? null : description,
    defaultPriceId: typeof product.default_price === 'string' ? product.default_price : null,
    images: imageUrls(product.images),
    metadata: listedMetadata(product.metadata, metadataKeys),
    created: product.created,
    deleted: false,
    observedAt,
  };
}

const CURRENCY = /^[a-z]{3}$/;

/** The amount of each currency a price can be paid in; null when Stripe sent none. */
function currencyOptions(
  value: PriceObject['currency_options'],
): Exclude<PriceState['currencyOptions'], undefined> {
  const entries = Object.entries(value ?? {})
    .filter(([code]) => CURRENCY.test(code))
    .map(([code, option]) => [
      code,
      { unitAmount: typeof option.unit_amount === 'number' ? option.unit_amount : null },
    ]);
  return entries.length === 0
    ? null
    : (Object.fromEntries(entries) as Record<string, { unitAmount: number | null }>);
}

/** The part of a fetched price the kit keeps. */
export function priceState(price: PriceObject, observedAt: number): PriceState {
  return {
    productId: price.product,
    active: price.active,
    currency: price.currency,
    unitAmount: typeof price.unit_amount === 'number' ? price.unit_amount : null,
    currencyOptions: currencyOptions(price.currency_options),
    transformQuantity:
      price.transform_quantity == null
        ? null
        : { divideBy: price.transform_quantity.divide_by, round: price.transform_quantity.round },
    taxBehavior: price.tax_behavior ?? null,
    type: price.type,
    interval: price.recurring?.interval ?? null,
    intervalCount: price.recurring?.interval_count ?? null,
    billingScheme: price.billing_scheme ?? null,
    usageType: price.recurring?.usage_type ?? null,
    tiersMode: price.tiers_mode ?? null,
    tiers:
      price.tiers === undefined
        ? null
        : price.tiers.map((tier) => ({
            upTo: tier.up_to,
            unitAmount: tier.unit_amount,
            flatAmount: tier.flat_amount,
          })),
    lookupKey:
      typeof price.lookup_key === 'string' && price.lookup_key !== '' ? price.lookup_key : null,
    created: price.created,
    deleted: false,
    observedAt,
  };
}
