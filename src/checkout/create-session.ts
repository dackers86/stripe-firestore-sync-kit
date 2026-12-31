import {
  checkedCustomerMetadata,
  customerMetadataKeyPart,
  type CustomerMetadata,
} from '../customers/extra-metadata.js';
import { createHash } from 'node:crypto';
import type {
  CheckoutMode,
  CheckoutSessionParams,
  CustomerStore,
  PriceCatalogue,
  StripeClient,
  TrialStore,
} from './types.js';
import { answerRefusal, clientMode } from '../mode.js';
import { oneSession } from './one-session.js';
import { MAX_LIFETIME_MINUTES, MIN_LIFETIME_MINUTES, sessionExpiry } from './session-expiry.js';
import type { ErasedUserStore } from '../erasure/erased-types.js';
import { assertErasedStore, isErased } from '../erasure/is-erased.js';
import { isUserId } from '../user-id.js';
import { groupTrial } from './group-trials.js';
import { faultEntry, isIdempotencyConflict, isRejectedByStripe } from '../stripe-fault.js';

/** Fixed answers. A refusal carries one of these codes and nothing else: no message, no value from the request. */
export type CheckoutErrorCode =
  | 'unauthenticated'
  /** The user was erased: the sign-in token is older than the erasure. */
  | 'user_erased'
  | 'invalid_request'
  | 'price_not_allowed'
  | 'price_not_supported'
  | 'already_subscribed'
  /** Another Checkout Session of the user for this price was made at the same time: ask again. */
  | 'session_conflict'
  /** A subscription to the price waits for its payment in the app's payment sheet: pay it there, or try again after Stripe expired it. */
  | 'payment_pending'
  | 'url_not_allowed'
  | 'invalid_price_options'
  | 'upstream_error'
  /** Stripe refused the request itself (a revoked key, a missing permission, a bad request): trying again cannot fix it. */
  | 'upstream_rejected'
  | 'live_mode_refused'
  | 'mode_mismatch';

/**
 * With `already_subscribed`, the Stripe status of the subscription the user holds (`active`, `trialing`, `past_due`, `unpaid`, `paused`, or
 * `incomplete` while a completed session is still being processed), so an app can tell "you have it" from "fix your payment". Absent when the
 * status is not known. It is one of Stripe's fixed status words, never a value from the request.
 */
export type CheckoutResult =
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly code: CheckoutErrorCode; readonly status?: string };

/**
 * A log line: a fixed code and, on success, the mode; on a failed Stripe call also the class and code of the error as plain tokens.
 * Never a user id, price, customer, url or message.
 */
export interface CheckoutLogEntry {
  readonly code:
    CheckoutErrorCode | 'session_created' | 'session_reused' | 'abandoned_cancel_failed';
  readonly mode?: CheckoutMode;
  readonly errorClass?: string;
  readonly errorCode?: string;
}

/**
 * Options for the sessions of one price. Each is off unless it is set, and none can come from the request.
 * `automaticTax`, `allowPromotionCodes` and `billingAddressCollection` map to the Checkout Session parameters of the same names. There is no
 * `customerCreation`: the kit always sends the customer, and Stripe refuses `customer_creation` together with `customer`. `saveAddressToCustomer` sends `customer_update` with `address` set to `auto`: Checkout then decides whether to update
 * the customer with details from the session.
 * `automaticTax` sends the same `customer_update`, so the address entered in Checkout can replace the one stored on the customer.
 * `keepCustomerAddress` (only with `automaticTax`, not with `saveAddressToCustomer`) leaves it out: Stripe then calculates tax from the stored
 * address, and refuses the session for a customer without a valid one.
 * `discount` takes one coupon id or one promotion code id (`promo_...`, not the code a customer types) and sends it as `discounts`. Stripe refuses
 * `discounts` together with `allow_promotion_codes`, so a price cannot have both `discount` and `allowPromotionCodes`.
 * `invoiceCreation` (payment mode only) sends `invoice_creation` enabled, so Checkout makes an invoice for the one-off payment, with the user id in the invoice
 * metadata. The kit's invoice handlers record subscription invoices only and skip this one. Stripe may charge a fee for it.
 * `adjustableQuantity` lets the buyer change the quantity in Checkout between `minimum` (default 1) and `maximum` (default 99, at most 999999). The
 * configured quantity, or one, is where it starts and must be inside the limits.
 * `trialDays` (subscription mode only) is a whole number of days from 1 to 730 that goes to Checkout as `subscription_data.trial_period_days`. It needs a
 * `trials` store in the config, and each user gets the trial of a price once: a later session for the same user and price has no trial.
 * `trialWithoutCard` (with `trialDays` only) starts that trial with no payment method (`payment_method_collection` `if_required`) and says what
 * happens when it ends with still none: `cancel` the subscription, or `pause` it.
 */
export interface CheckoutPriceOptions {
  readonly automaticTax?: boolean;
  readonly allowPromotionCodes?: boolean;
  readonly billingAddressCollection?: 'auto' | 'required';
  readonly saveAddressToCustomer?: boolean;
  readonly keepCustomerAddress?: boolean;
  readonly trialDays?: number;
  readonly trialWithoutCard?: 'cancel' | 'pause';
  readonly invoiceCreation?: boolean;
  readonly adjustableQuantity?: { readonly minimum?: number; readonly maximum?: number };
  readonly discount?: { readonly coupon: string } | { readonly promotionCode: string };
}

/** The email of a new customer for a user id, or nothing. */
export type CustomerEmail = (uid: string) => string | undefined | Promise<string | undefined>;

export interface CheckoutConfigInput {
  readonly stripe: StripeClient;
  readonly store: CustomerStore;
  /** The price allowlist: each price id the kit may sell, with the Checkout mode it is sold in. */
  readonly prices: Readonly<Record<string, CheckoutMode>>;
  /**
   * Optional. A synced catalogue (see `createCatalogueLookup`) that can sell a price the allowlist does not list. The allowlist is checked first and
   * wins; the catalogue is read only for a price that is not on it. Without a catalogue only the allowlist sells, and the allowlist must not be empty.
   */
  readonly catalogue?: PriceCatalogue;
  /**
   * Optional. The quantity of each price, chosen by the server and keyed by price id (a price from the allowlist or from the catalogue): a whole number
   * from 1 to 10000. A price without an entry is sold with a quantity of one. The request cannot set it.
   */
  readonly quantities?: Readonly<Record<string, number>>;
  /**
   * Optional. The tax rates of each price, chosen by the server and keyed by price id (a price from the allowlist or from the catalogue): 1 to 10 tax rate
   * ids (`txr_...`), sent as `tax_rates` on the line item. A request that carries tax rates is refused with `invalid_request`. A price with tax rates
   * cannot also have `automaticTax`: Stripe refuses manual tax rates when automatic tax is on.
   */
  readonly taxRates?: Readonly<Record<string, readonly string[]>>;
  /** Where Stripe may send a customer after paying. The first entry is the default. Exact matches only. */
  readonly successUrls: readonly string[];
  /** Where Stripe may send a customer who backs out. The first entry is the default. Exact matches only. */
  readonly cancelUrls: readonly string[];
  /**
   * Optional. Asks Checkout to collect a tax ID: `optional` collects one without requiring it, `if_supported` requires it when collection is supported
   * for the billing address country. It applies to every session this function creates and is never read from the request. Off when absent.
   */
  readonly taxIdCollection?: 'optional' | 'if_supported';
  /**
   * Optional. How long a Checkout session this function creates stays open, in whole minutes from 30 to 1440 (30 minutes to 24 hours, the limits of
   * Stripe's `expires_at`). Anything else is a `TypeError` when the config is defined. It applies to every session and is never read from the
   * request. Absent: Stripe's own default, 24 hours.
   */
  readonly sessionLifetimeMinutes?: number;
  /**
   * Optional. Off when absent. A subscription of the payment sheet whose first payment was never started makes Checkout answer `payment_pending` until
   * Stripe expires it, about 23 hours after it was made. With this, in whole minutes from 10 to 1380, Checkout cancels such a subscription once it is that
   * old, and then sells as usual. The first invoice is voided, which makes Stripe expire the subscription, and only after the payment is read again and still
   * has not been started: a subscription with a payment in progress, one that needs the buyer to act, or one that is paid is never cancelled, and neither is
   * one that cannot be read. A free trial is not touched:
   * a subscription that gave a trial is not waiting for a payment, and the trial claim stays as it was. Anything else is a `TypeError` when the config is defined.
   */
  readonly cancelAbandonedAfterMinutes?: number;
  /**
   * Optional. Options for the sessions of individual prices, keyed by price id (a price from the allowlist or from the catalogue). A price without an
   * entry gets none. An option name the kit does not know (`customerCreation` included) or a value an option does not allow is refused when the
   * config is defined.
   */
  readonly options?: Readonly<Record<string, CheckoutPriceOptions>>;
  /**
   * Optional. Named groups of subscription prices, for example a monthly and a yearly price of one product: each group is a list of two or more
   * price ids, and a price is in one group at most. A subscription to any price of a group that the user holds, or whose first payment is being
   * processed, refuses a checkout for every other price of the group with `already_subscribed`, and a checkout for one price expires an open
   * session of another price of its group, so only one of them can be paid. A price outside every group behaves as before. The group names are
   * labels for the config and are never sent to Stripe. This does not change a setting of the Stripe account.
   */
  readonly priceGroups?: Readonly<Record<string, readonly string[]>>;
  /** Required when any price sets `trialDays`: remembers which user has had the trial of which price. */
  readonly trials?: TrialStore;
  /** The clock in milliseconds, and the pause between two reads of Stripe. Tests replace them. */
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  /** Optional. Metadata added to each customer the kit creates, beside `firebaseUid`; give every function that creates customers the same value. */
  readonly customerMetadata?: CustomerMetadata;
  /**
   * Optional. Decides the email of a customer this function creates: it gets the user id and answers an email address, or nothing for a customer with
   * no email (Checkout then asks the buyer). Stripe prefills the address in Checkout. It is asked only when a customer is made, never for one that
   * exists, and the kit never uses an email to link or find a customer. An answer that is not an email address, or a function that fails, refuses the
   * sale before Stripe is called.
   */
  readonly customerEmail?: CustomerEmail;
  /**
   * Optional. The erased-user store the erasure writes to. A user it marks is refused with `user_erased`, before anything is made and again before
   * anything is handed out, so a sign-in token issued before the erasure cannot start a payment. Without it nobody is refused for this.
   */
  readonly erased?: ErasedUserStore | false;
  readonly log?: (entry: CheckoutLogEntry) => void;
}

export type CheckoutConfig = CheckoutConfigInput;

/** The config of the embedded form: the same as the hosted page's, with return urls in place of success and cancel urls. */
export interface EmbeddedCheckoutConfigInput extends Omit<
  CheckoutConfigInput,
  'successUrls' | 'cancelUrls'
> {
  /** Where Stripe returns a customer after the embedded form. The first entry is the default. Exact matches only; `{CHECKOUT_SESSION_ID}` may be part of one. */
  readonly returnUrls: readonly string[];
}

export interface EmbeddedCheckoutRequest {
  readonly uid: string | undefined;
  readonly priceId: unknown;
  readonly returnUrl?: unknown;
}

export type EmbeddedCheckoutResult =
  | { readonly ok: true; readonly clientSecret: string }
  | { readonly ok: false; readonly code: CheckoutErrorCode; readonly status?: string };

/**
 * What the caller supplies. `uid` is the id of the signed-in user as the platform verified it (for a callable function,
 * the auth context): it is never read from the request data. Price and urls are choices from the allowlists.
 */
export interface CheckoutRequest {
  readonly uid: string | undefined;
  readonly priceId: unknown;
  readonly successUrl?: unknown;
  readonly cancelUrl?: unknown;
}

const PRICE_ID = /^price_[A-Za-z0-9_]{1,200}$/;
const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export function checkedUrls(value: unknown, name: string): readonly string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new TypeError(`${name} must be a non-empty list of urls`);
  }
  const out: string[] = [];
  for (const item of value as unknown[]) {
    let parsed: URL | undefined;
    try {
      parsed = typeof item === 'string' ? new URL(item) : undefined;
    } catch {
      parsed = undefined;
    }
    const secure =
      parsed?.protocol === 'https:' ||
      (parsed?.protocol === 'http:' && LOCAL_HOSTS.has(parsed.hostname));
    if (
      typeof item !== 'string' ||
      parsed === undefined ||
      !secure ||
      parsed.username !== '' ||
      parsed.password !== '' ||
      parsed.hash !== ''
    ) {
      throw new TypeError(
        `${name} must hold https urls (http only for localhost) without credentials or a fragment`,
      );
    }
    out.push(item);
  }
  return out;
}

const MAX_QUANTITY = 10_000;
const TAX_RATE_ID = /^txr_[A-Za-z0-9]{1,200}$/;
const MAX_TAX_RATES = 10;
/** Names under which a caller might try to choose tax rates. Only the configuration chooses them. */
const TAX_RATE_FIELDS = ['taxRates', 'tax_rates', 'taxRate', 'tax_rate'];

function checkedTaxRates(
  value: unknown,
  options: Readonly<Record<string, CheckoutPriceOptions>> | undefined,
): Readonly<Record<string, readonly string[]>> | undefined {
  if (value === undefined) return undefined;
  const fail = (): never => {
    throw new TypeError('taxRates must map price ids to 1 to 10 tax rate ids (txr_...)');
  };
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return fail();
  const out: Record<string, readonly string[]> = {};
  for (const [priceId, rates] of Object.entries(value)) {
    if (
      !PRICE_ID.test(priceId) ||
      !Array.isArray(rates) ||
      rates.length < 1 ||
      rates.length > MAX_TAX_RATES ||
      !rates.every((rate): rate is string => typeof rate === 'string' && TAX_RATE_ID.test(rate))
    )
      return fail();
    if (options !== undefined && Object.hasOwn(options, priceId) && options[priceId]?.automaticTax)
      throw new TypeError('a price cannot have both taxRates and automaticTax');
    out[priceId] = [...rates];
  }
  return out;
}

export function checkedQuantities(value: unknown): Readonly<Record<string, number>> | undefined {
  if (value === undefined) return undefined;
  const fail = (): never => {
    throw new TypeError('quantities must map price ids to whole numbers from 1 to 10000');
  };
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return fail();
  const out: Record<string, number> = {};
  for (const [priceId, quantity] of Object.entries(value)) {
    if (
      !PRICE_ID.test(priceId) ||
      typeof quantity !== 'number' ||
      !Number.isInteger(quantity) ||
      quantity < 1 ||
      quantity > MAX_QUANTITY
    )
      return fail();
    out[priceId] = quantity;
  }
  return out;
}

export function checkedPriceGroups(
  value: unknown,
): Readonly<Record<string, readonly string[]>> | undefined {
  if (value === undefined) return undefined;
  const fail = (): never => {
    throw new TypeError(
      'priceGroups must map a name to two or more different price ids, and a price may be in one group only',
    );
  };
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return fail();
  const out: Record<string, readonly string[]> = {};
  const seen = new Set<string>();
  for (const [name, ids] of Object.entries(value)) {
    if (name === '' || !Array.isArray(ids) || ids.length < 2) return fail();
    const group: string[] = [];
    for (const id of ids as unknown[]) {
      if (typeof id !== 'string' || !PRICE_ID.test(id) || seen.has(id)) return fail();
      seen.add(id);
      group.push(id);
    }
    out[name] = group;
  }
  return out;
}

/** The other prices of the group the price is in, or none. */
export function groupmates(
  groups: Readonly<Record<string, readonly string[]>> | undefined,
  priceId: string,
): readonly string[] {
  const group = Object.values(groups ?? {}).find((ids) => ids.includes(priceId));
  return group === undefined ? [] : group.filter((id) => id !== priceId);
}

const OPTION_NAMES = new Set([
  'automaticTax',
  'allowPromotionCodes',
  'billingAddressCollection',
  'saveAddressToCustomer',
  'keepCustomerAddress',
  'trialDays',
  'trialWithoutCard',
  'discount',
  'invoiceCreation',
  'adjustableQuantity',
]);
const MAX_TRIAL_DAYS = 730;
const MAX_ADJUSTABLE = 999_999;
const COUPON_ID = /^[A-Za-z0-9_-]{1,200}$/;
const PROMOTION_CODE_ID = /^promo_[A-Za-z0-9]{1,200}$/;

/** A copy of a discount that names exactly one coupon or one promotion code, or undefined for anything else. */
function checkedAdjustableQuantity(
  value: unknown,
): { readonly minimum: number; readonly maximum: number } | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  if (Object.keys(value).some((key) => key !== 'minimum' && key !== 'maximum')) return undefined;
  const { minimum = 1, maximum = 99 } = value as { minimum?: unknown; maximum?: unknown };
  if (typeof minimum !== 'number' || typeof maximum !== 'number') return undefined;
  if (!Number.isInteger(minimum) || !Number.isInteger(maximum)) return undefined;
  if (minimum < 1 || maximum <= minimum || maximum > MAX_ADJUSTABLE) return undefined;
  return { minimum, maximum };
}

function checkedDiscount(value: unknown): CheckoutPriceOptions['discount'] {
  if (typeof value !== 'object' || value === null) return undefined;
  const entries = Object.entries(value);
  const [name, id] = entries[0] ?? [];
  if (entries.length !== 1 || typeof id !== 'string') return undefined;
  if (name === 'coupon' && COUPON_ID.test(id)) return { coupon: id };
  if (name === 'promotionCode' && PROMOTION_CODE_ID.test(id)) return { promotionCode: id };
  return undefined;
}

function checkedOptions(
  value: unknown,
  prices: Readonly<Record<string, CheckoutMode>>,
): Readonly<Record<string, CheckoutPriceOptions>> | undefined {
  if (value === undefined) return undefined;
  const fail = (): never => {
    throw new TypeError('options must map price ids to known options with allowed values');
  };
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return fail();
  const out: Record<string, CheckoutPriceOptions> = {};
  for (const [priceId, raw] of Object.entries(value)) {
    if (!PRICE_ID.test(priceId) || typeof raw !== 'object' || raw === null || Array.isArray(raw))
      return fail();
    const entry = raw as Record<string, unknown>;
    const copy: { -readonly [K in keyof CheckoutPriceOptions]: CheckoutPriceOptions[K] } = {};
    for (const [name, option] of Object.entries(entry)) {
      if (!OPTION_NAMES.has(name)) return fail();
      switch (name) {
        case 'billingAddressCollection':
          if (option !== 'auto' && option !== 'required') return fail();
          copy.billingAddressCollection = option;
          break;
        case 'automaticTax':
          if (typeof option !== 'boolean') return fail();
          copy.automaticTax = option;
          break;
        case 'trialWithoutCard':
          if (option !== 'cancel' && option !== 'pause') return fail();
          copy.trialWithoutCard = option;
          break;
        case 'trialDays':
          if (
            typeof option !== 'number' ||
            !Number.isInteger(option) ||
            option < 1 ||
            option > MAX_TRIAL_DAYS
          )
            return fail();
          if (Object.hasOwn(prices, priceId) && prices[priceId] === 'payment') return fail();
          copy.trialDays = option;
          break;
        case 'discount': {
          const discount = checkedDiscount(option);
          if (discount === undefined) return fail();
          copy.discount = discount;
          break;
        }
        case 'adjustableQuantity': {
          const limits = checkedAdjustableQuantity(option);
          if (limits === undefined) return fail();
          copy.adjustableQuantity = limits;
          break;
        }
        case 'invoiceCreation':
          if (typeof option !== 'boolean') return fail();
          if (option && Object.hasOwn(prices, priceId) && prices[priceId] === 'subscription')
            return fail();
          copy.invoiceCreation = option;
          break;
        case 'saveAddressToCustomer':
          if (typeof option !== 'boolean') return fail();
          copy.saveAddressToCustomer = option;
          break;
        case 'keepCustomerAddress':
          if (typeof option !== 'boolean') return fail();
          copy.keepCustomerAddress = option;
          break;
        default:
          if (typeof option !== 'boolean') return fail();
          copy.allowPromotionCodes = option;
      }
    }
    if (copy.discount !== undefined && copy.allowPromotionCodes === true) return fail();
    if (
      copy.keepCustomerAddress === true &&
      (copy.automaticTax !== true || copy.saveAddressToCustomer === true)
    )
      return fail();
    out[priceId] = copy;
  }
  return out;
}

/** Checks the config and copies the allowlists, so editing the objects passed in later cannot widen them. */
/** Every check of a config but the urls, which differ between the hosted page and the embedded form. */
function checkedConfig<T extends Omit<CheckoutConfigInput, 'successUrls' | 'cancelUrls'>>(
  input: T,
) {
  const stripe = input.stripe as Partial<StripeClient> | undefined;
  if (
    typeof stripe?.customers?.create !== 'function' ||
    typeof stripe.checkout?.sessions.create !== 'function' ||
    typeof stripe.subscriptions?.list !== 'function'
  ) {
    throw new TypeError(
      'stripe must provide customers.create, checkout.sessions.create and subscriptions.list',
    );
  }
  const sellsSubscriptions =
    input.catalogue !== undefined || Object.values(input.prices as object).includes('subscription');
  const sessions = stripe.checkout.sessions as Partial<StripeClient['checkout']['sessions']>;
  if (
    sellsSubscriptions &&
    (typeof sessions.list !== 'function' ||
      typeof sessions.expire !== 'function' ||
      typeof sessions.update !== 'function')
  ) {
    throw new TypeError(
      'to sell a subscription, stripe must also provide checkout.sessions.list, expire and update',
    );
  }
  const store = input.store as Partial<CustomerStore> | undefined;
  if (typeof store?.get !== 'function' || typeof store.putIfAbsent !== 'function') {
    throw new TypeError('store must provide get and putIfAbsent');
  }
  const catalogue = input.catalogue as Partial<PriceCatalogue> | undefined;
  if (catalogue !== undefined && typeof catalogue.lookup !== 'function') {
    throw new TypeError('catalogue must provide lookup');
  }
  const entries = Object.entries(input.prices as Readonly<Record<string, unknown>>);
  if (entries.length === 0 && catalogue === undefined) {
    throw new TypeError('prices must list at least one price id, or a catalogue must be given');
  }
  const prices: Record<string, CheckoutMode> = {};
  for (const [id, mode] of entries) {
    if (!PRICE_ID.test(id) || (mode !== 'payment' && mode !== 'subscription')) {
      throw new TypeError('prices must map price ids (price_...) to payment or subscription');
    }
    prices[id] = mode;
  }
  const taxIdSetting: unknown = input.taxIdCollection;
  if (
    taxIdSetting !== undefined &&
    taxIdSetting !== 'optional' &&
    taxIdSetting !== 'if_supported'
  ) {
    throw new TypeError('taxIdCollection must be optional or if_supported');
  }
  const options = checkedOptions(input.options, prices);
  const trials = input.trials as Partial<TrialStore> | undefined;
  if (
    trials !== undefined &&
    (typeof trials.claim !== 'function' || typeof trials.releaseClaim !== 'function')
  ) {
    throw new TypeError('trials must provide claim and releaseClaim');
  }
  if (
    Object.values(options ?? {}).some(
      (entry) => entry.trialWithoutCard !== undefined && entry.trialDays === undefined,
    )
  ) {
    throw new TypeError('trialWithoutCard needs trialDays');
  }
  if (
    trials === undefined &&
    options !== undefined &&
    Object.values(options).some((entry) => entry.trialDays !== undefined)
  ) {
    throw new TypeError('a price with trialDays needs a trials store');
  }
  assertErasedStore(input.erased);
  const customerMetadata = checkedCustomerMetadata(input.customerMetadata);
  const lifetime: unknown = input.sessionLifetimeMinutes;
  if (
    lifetime !== undefined &&
    (typeof lifetime !== 'number' ||
      !Number.isInteger(lifetime) ||
      lifetime < MIN_LIFETIME_MINUTES ||
      lifetime > MAX_LIFETIME_MINUTES)
  )
    throw new TypeError('sessionLifetimeMinutes must be a whole number from 30 to 1440');
  const abandoned: unknown = input.cancelAbandonedAfterMinutes;
  if (
    abandoned !== undefined &&
    (typeof abandoned !== 'number' ||
      !Number.isInteger(abandoned) ||
      abandoned < 10 ||
      abandoned > 1380)
  )
    throw new TypeError('cancelAbandonedAfterMinutes must be a whole number from 10 to 1380');
  if (abandoned !== undefined) {
    const calls = (input.stripe as { subscriptions?: Record<string, unknown> }).subscriptions;
    if (
      typeof calls?.['firstPayment'] !== 'function' ||
      typeof calls['cancelUnpaid'] !== 'function'
    )
      throw new TypeError(
        'cancelAbandonedAfterMinutes needs a client with firstPayment and cancelUnpaid',
      );
  }
  if (input.customerEmail !== undefined && typeof input.customerEmail !== 'function')
    throw new TypeError('customerEmail must be a function');
  const quantities = checkedQuantities(input.quantities);
  const priceGroups = checkedPriceGroups(input.priceGroups);
  const taxRates = checkedTaxRates(input.taxRates, options);
  for (const [priceId, { adjustableQuantity: limits }] of Object.entries(options ?? {})) {
    if (limits === undefined) continue;
    const start =
      quantities !== undefined && Object.hasOwn(quantities, priceId) ? quantities[priceId] : 1;
    if (start === undefined || start < (limits.minimum ?? 1) || start > (limits.maximum ?? 99))
      throw new TypeError('the quantity of a price must be inside its adjustableQuantity limits');
  }
  return {
    ...input,
    ...(customerMetadata === undefined ? {} : { customerMetadata }),
    ...(options === undefined ? {} : { options }),
    ...(quantities === undefined ? {} : { quantities }),
    ...(priceGroups === undefined ? {} : { priceGroups }),
    ...(taxRates === undefined ? {} : { taxRates }),
    prices,
  };
}

export function defineCheckoutConfig(input: CheckoutConfigInput): CheckoutConfig {
  return {
    ...checkedConfig(input),
    successUrls: checkedUrls(input.successUrls, 'successUrls'),
    cancelUrls: checkedUrls(input.cancelUrls, 'cancelUrls'),
  };
}

/**
 * The idempotency key for creating a user's customer: the same user always gets the same key, and the key holds a hash,
 * not the user id (Stripe advises against personal identifiers in keys; keys may be 255 characters long).
 */
export function customerIdempotencyKey(uid: string): string {
  return `kit-customer-${createHash('sha256').update(uid).digest('hex')}`;
}

function isHostedPage(url: unknown): url is string {
  if (typeof url !== 'string') return false;
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

/** What `ensureCustomer` needs: the one Stripe call that creates a customer, and the mapping store. */
export interface CustomerDeps {
  readonly stripe: Pick<StripeClient, 'customers'>;
  readonly store: CustomerStore;
  readonly customerMetadata?: CustomerMetadata;
  readonly customerEmail?: CustomerEmail;
  /** The erased-user store: a user it marks is never linked to a customer found in Stripe. */
  readonly erased?: ErasedUserStore | false;
}

/** What Stripe takes as an email address: one `@` between text, a dot in the domain, no space or control character, at most 512 characters. */
const EMAIL_ADDRESS = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isEmailAddress(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 512 || !EMAIL_ADDRESS.test(value)) return false;
  for (let at = 0; at < value.length; at += 1) {
    const code = value.charCodeAt(at);
    if (code <= 0x1f || code === 0x7f) return false;
  }
  return true;
}

/**
 * The parameters of a new customer, and the email to set on it afterwards. The email, when the function gives one, is checked here, before Stripe is called. A
 * failing function or a value that is not an email address throws an error that holds neither the value nor the function's message. The email is not part of the
 * create request: the request then carries the metadata only, so it is the same whatever the email, and Stripe replays the first answer for its idempotency key.
 */
async function customerParams(deps: CustomerDeps, uid: string) {
  const params = { metadata: { ...deps.customerMetadata, firebaseUid: uid } };
  if (deps.customerEmail === undefined) return { params };
  let email: unknown;
  try {
    email = await deps.customerEmail(uid);
  } catch {
    throw new TypeError('customerEmail failed');
  }
  if (email === undefined) return { params };
  if (!isEmailAddress(email))
    throw new TypeError('customerEmail must answer an email address of at most 512 characters');
  return { params, email };
}

/**
 * Sets the email on a customer only when it has none (a deleted customer, or one with an email already, is left alone, so a later change by the buyer or the app is
 * never overwritten). It never throws: a client that cannot read or update a customer, or a failing call, leaves the customer as it is and the checkout goes on.
 */
async function setEmailWhenEmpty(
  deps: CustomerDeps,
  customerId: string,
  email: string | undefined,
): Promise<void> {
  const api = deps.stripe.customers;
  if (email === undefined || api.retrieve === undefined || api.update === undefined) return;
  try {
    const held = await api.retrieve(customerId);
    if (held.deleted || (typeof held.email === 'string' && held.email !== '')) return;
    await api.update(customerId, { email });
  } catch {
    // The email is a convenience: Checkout asks the buyer for one when the customer has none.
  }
}

function newCustomerKey(deps: CustomerDeps, uid: string): string {
  return customerIdempotencyKey(uid) + customerMetadataKeyPart(deps.customerMetadata);
}

/**
 * The Stripe customer mapped to this user: the stored one, else a new one recorded in the store (the first writer wins). `created` says that
 * this call asked Stripe for a customer and its customer is the recorded one. The customer is created with the user id in its metadata and an
 * idempotency key made from a hash of the user id, so every caller, the checkout function and an Auth trigger alike, asks for the same customer.
 * Stripe does not save the result of a request that conflicts with one still running under the same idempotency key,
 * so a concurrent first call can be refused although the other call worked: look the stored customer up again before
 * giving up.
 */
export async function ensureCustomer(
  deps: CustomerDeps,
  uid: string,
): Promise<{ readonly customerId: string; readonly created: boolean }> {
  const known = await deps.store.get(uid);
  if (known !== undefined) return { customerId: known, created: false };
  const { params, email } = await customerParams(deps, uid);
  try {
    const created = await deps.stripe.customers.create(params, {
      idempotencyKey: newCustomerKey(deps, uid),
    });
    const recorded = await deps.store.putIfAbsent(uid, created.id);
    if (recorded === created.id) await setEmailWhenEmpty(deps, recorded, email);
    return { customerId: recorded, created: recorded === created.id };
  } catch (error) {
    const winner = await deps.store.get(uid);
    if (winner !== undefined) return { customerId: winner, created: false };
    const found = isIdempotencyConflict(error) ? await findOwnCustomer(deps, uid) : undefined;
    if (found === undefined) throw error;
    return { customerId: await deps.store.putIfAbsent(uid, found), created: false };
  }
}

/** A value inside single quotes in a Stripe search query. */
function quoted(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

/**
 * The customer this kit made for a user, found by the metadata it puts on every customer it makes (`firebaseUid` and the configured
 * `customerMetadata`), never by an email address. Used only when Stripe refused to make the customer again because the key was used before with
 * other parameters, for example another email. It answers a customer only when all of these hold; otherwise undefined and the refusal stays:
 * the user is not erased, the client can search, the search worked and found exactly one customer whose metadata is exactly the expected
 * metadata (no more results, no other match), and Stripe still holds that customer (a search can lag behind a deletion).
 */
async function findOwnCustomer(deps: CustomerDeps, uid: string): Promise<string | undefined> {
  const customersApi = deps.stripe.customers;
  if (customersApi.search === undefined || customersApi.retrieve === undefined) return undefined;
  const expected: Record<string, string> = { ...deps.customerMetadata, firebaseUid: uid };
  try {
    if (await isErased(deps.erased, uid)) return undefined;
    const query = Object.entries(expected)
      .map(([key, value]) => `metadata[${quoted(key)}]:${quoted(value)}`)
      .join(' AND ');
    const { customers, hasMore } = await customersApi.search({ query, limit: 10 });
    if (hasMore) return undefined;
    // Stripe's search can be looser than an exact match (letter case), so the metadata is compared again
    const same = customers.filter((c) => {
      const have = c.metadata ?? {};
      return Object.entries(expected).every(([key, value]) => have[key] === value);
    });
    const [only] = same;
    if (same.length !== 1 || only === undefined) return undefined;
    const { deleted } = await customersApi.retrieve(only.id);
    return deleted ? undefined : only.id;
  } catch {
    return undefined;
  }
}

type Customer = Awaited<ReturnType<typeof ensureCustomer>>;

/** True for the error Stripe gives when a request names a customer it cannot use, such as a deleted one. */
export function isMissingCustomer(error: unknown): boolean {
  const fields = error as { code?: unknown; param?: unknown } | null | undefined;
  return fields?.code === 'resource_missing' && fields.param === 'customer';
}

/**
 * A new customer in place of a stored one that Stripe says was deleted, or undefined when there is nothing to replace: Stripe
 * does not confirm the deletion (an id of the other mode is also "missing"), or the client or store cannot do it. The old id is
 * part of the idempotency key, so Stripe does not replay the creation of the deleted customer.
 */
export async function replaceDeletedCustomer(
  deps: CustomerDeps,
  uid: string,
  oldId: string,
): Promise<{ readonly customerId: string; readonly created: boolean } | undefined> {
  const { customers } = deps.stripe;
  if (customers.retrieve === undefined || deps.store.replace === undefined) return undefined;
  if (!(await customers.retrieve(oldId)).deleted) return undefined;
  const { params, email } = await customerParams(deps, uid);
  const created = await customers.create(params, {
    idempotencyKey: `${newCustomerKey(deps, uid)}-after-${oldId}`,
  });
  const recorded = await deps.store.replace(uid, oldId, created.id);
  if (recorded === undefined) return undefined; // the mapping was removed meanwhile: leave it removed
  if (recorded === created.id) await setEmailWhenEmpty(deps, recorded, email);
  return { customerId: recorded, created: recorded === created.id };
}

/** The session parameters that a price's options add; nothing when it has none. */
function optionParams(
  options: CheckoutConfig['options'],
  priceId: string,
): Partial<CheckoutSessionParams> {
  const own =
    options !== undefined && Object.hasOwn(options, priceId) ? options[priceId] : undefined;
  if (own === undefined) return {};
  return {
    ...(own.automaticTax === true ? { automatic_tax: { enabled: true as const } } : {}),
    ...(own.allowPromotionCodes === true ? { allow_promotion_codes: true as const } : {}),
    ...(own.discount === undefined
      ? {}
      : {
          discounts: [
            'coupon' in own.discount
              ? { coupon: own.discount.coupon }
              : { promotion_code: own.discount.promotionCode },
          ],
        }),
    ...(own.billingAddressCollection !== undefined
      ? { billing_address_collection: own.billingAddressCollection }
      : {}),
  };
}

/**
 * The `customer_update` of a session. The kit always sends an existing customer, and Stripe refuses automatic tax and tax ID
 * collection for one without an address unless Checkout may save it; tax ID collection also needs the name.
 */
function customerUpdate(config: SellingConfig, priceId: string): Partial<CheckoutSessionParams> {
  const own =
    config.options !== undefined && Object.hasOwn(config.options, priceId)
      ? config.options[priceId]
      : undefined;
  const taxId = config.taxIdCollection !== undefined;
  if (own?.keepCustomerAddress === true)
    return taxId ? { customer_update: { name: 'auto' as const } } : {};
  if (!taxId && own?.automaticTax !== true && own?.saveAddressToCustomer !== true) return {};
  return {
    customer_update: {
      address: 'auto' as const,
      ...(taxId ? { name: 'auto' as const } : {}),
    },
  };
}

/**
 * Builds the checkout function: for a signed-in user it creates (or reuses) the Stripe customer mapped to that user,
 * creates a hosted Checkout Session for an allowlisted price, and returns only the session url.
 * The mode comes from the allowlist, the quantity comes from the config (`quantities`, one when a price has no entry) and never from the request, the user id goes into the metadata from the server side, and the
 * allowlists are checked before Stripe or the store is touched.
 */
export function createCheckoutSession(
  input: CheckoutConfigInput,
): (request: CheckoutRequest) => Promise<CheckoutResult> {
  const config = defineCheckoutConfig(input);
  const successUrls = new Set(config.successUrls);
  const cancelUrls = new Set(config.cancelUrls);
  const sell = sessionSeller(config, (session) =>
    isHostedPage(session.url) ? session.url : undefined,
  );
  return async (request) => {
    const { successUrl, cancelUrl } = request;
    const result = await sell(request, [successUrl, cancelUrl], () => {
      // `sell` has refused a url that is not text before this runs
      const success = (successUrl as string | undefined) ?? config.successUrls[0];
      const cancel = (cancelUrl as string | undefined) ?? config.cancelUrls[0];
      if (success === undefined || cancel === undefined) return 'invalid_request';
      if (!successUrls.has(success) || !cancelUrls.has(cancel)) return 'url_not_allowed';
      return { success_url: success, cancel_url: cancel };
    });
    return result.ok ? { ok: true, url: result.value } : result;
  };
}

/**
 * The same as `createCheckoutSession`, for Checkout's embedded form: the session has a return url instead of success and cancel urls, and the
 * answer is its client secret, which the signed-in user's page gives to Stripe.js. Do not log or store the client secret.
 */
export function createEmbeddedCheckoutSession(
  input: EmbeddedCheckoutConfigInput,
): (request: EmbeddedCheckoutRequest) => Promise<EmbeddedCheckoutResult> {
  const config = {
    ...checkedConfig(input),
    returnUrls: checkedUrls(input.returnUrls, 'returnUrls'),
  };
  const returnUrls = new Set(config.returnUrls);
  const sell = sessionSeller(config, (session) => session.client_secret || undefined);
  return async (request) => {
    const { returnUrl } = request;
    const result = await sell(request, [returnUrl], () => {
      const back = (returnUrl as string | undefined) ?? config.returnUrls[0];
      if (back === undefined) return 'invalid_request';
      if (!returnUrls.has(back)) return 'url_not_allowed';
      return { ui_mode: 'embedded_page', return_url: back };
    });
    return result.ok ? { ok: true, clientSecret: result.value } : result;
  };
}

type SellingConfig = Omit<CheckoutConfig, 'successUrls' | 'cancelUrls'>;
type Addresses = Pick<
  CheckoutSessionParams,
  'success_url' | 'cancel_url' | 'ui_mode' | 'return_url'
>;

/** What both forms of Checkout share: every check and every Stripe call. They differ in the addresses sent and in what is handed out. */
function sessionSeller(
  config: SellingConfig,
  handOut: (session: {
    readonly url: string | null;
    readonly client_secret?: string | null;
  }) => string | undefined,
) {
  const stripeMode = clientMode(config.stripe);

  const say = (entry: CheckoutLogEntry): void => {
    try {
      config.log?.(entry);
    } catch {
      /* a failing logger never changes an answer */
    }
  };
  const refuse = (
    code: CheckoutErrorCode,
    error?: unknown,
    status?: string,
  ): { readonly ok: false; readonly code: CheckoutErrorCode; readonly status?: string } => {
    say({ code, ...(error === undefined ? {} : faultEntry(error)) });
    return { ok: false, code, ...(status === undefined ? {} : { status }) };
  };

  return async (
    request: { readonly uid: string | undefined; readonly priceId: unknown },
    /** The urls the request names: each must be text or absent, checked before the price. */
    urls: readonly unknown[],
    addressesOf: () => Addresses | CheckoutErrorCode,
  ) => {
    const uid: unknown = request.uid;
    if (!isUserId(uid)) return refuse('unauthenticated');

    const { priceId } = request;
    if (
      typeof priceId !== 'string' ||
      priceId === '' ||
      urls.some((url) => url !== undefined && typeof url !== 'string') ||
      TAX_RATE_FIELDS.some((field) => Object.hasOwn(request, field))
    ) {
      return refuse('invalid_request');
    }
    let mode: CheckoutMode | 'unsupported' | undefined = Object.hasOwn(config.prices, priceId)
      ? config.prices[priceId]
      : undefined;
    if (mode === undefined) {
      if (config.catalogue === undefined || !PRICE_ID.test(priceId))
        return refuse('price_not_allowed');
      try {
        mode = await config.catalogue.lookup(priceId);
      } catch {
        return refuse('upstream_error');
      }
      if (mode === undefined) return refuse('price_not_allowed');
      if (mode === 'unsupported') return refuse('price_not_supported');
    }
    const priceOptions =
      config.options !== undefined && Object.hasOwn(config.options, priceId)
        ? config.options[priceId]
        : undefined;
    if (mode === 'payment' && priceOptions?.trialDays !== undefined)
      return refuse('invalid_price_options'); // trial days are for subscription mode only; a catalogue price's mode is known only here
    if (mode === 'subscription' && priceOptions?.invoiceCreation === true)
      return refuse('invalid_price_options'); // a subscription has its own invoices; Stripe refuses invoice_creation there
    const addresses = addressesOf();
    if (typeof addresses === 'string') return refuse(addresses);

    try {
      if (await isErased(config.erased, uid)) return refuse('user_erased');
      const sell = async ({ customerId: customer, created }: Customer) => {
        const metadata = { firebaseUid: uid };
        const quantity =
          config.quantities !== undefined && Object.hasOwn(config.quantities, priceId)
            ? (config.quantities[priceId] ?? 1)
            : 1;
        // the payment records the price, and the quantity only when the buyer cannot change it
        const paymentMetadata = {
          ...metadata,
          kitPriceId: priceId,
          ...(priceOptions?.adjustableQuantity === undefined
            ? { kitQuantity: String(quantity) }
            : {}),
        };
        const params: CheckoutSessionParams = {
          mode,
          customer,
          line_items: [
            {
              price: priceId,
              ...(priceOptions?.adjustableQuantity === undefined
                ? {}
                : {
                    adjustable_quantity: {
                      enabled: true as const,
                      ...priceOptions.adjustableQuantity,
                    },
                  }),
              quantity,
              ...(config.taxRates !== undefined && Object.hasOwn(config.taxRates, priceId)
                ? { tax_rates: config.taxRates[priceId] ?? [] }
                : {}),
            },
          ],
          ...addresses,
          // a payment-mode session carries the price and the quantity too: an order made free by a code has no payment to carry them
          metadata: mode === 'payment' ? paymentMetadata : metadata,
          ...(mode === 'payment' && priceOptions?.invoiceCreation === true
            ? { invoice_creation: { enabled: true as const, invoice_data: { metadata } } }
            : {}),
          ...(mode === 'payment'
            ? { payment_intent_data: { metadata: paymentMetadata } }
            : { subscription_data: { metadata } }),
          ...(config.taxIdCollection === undefined
            ? {}
            : {
                tax_id_collection: {
                  enabled: true as const,
                  required:
                    config.taxIdCollection === 'if_supported'
                      ? ('if_supported' as const)
                      : ('never' as const),
                },
              }),
          ...optionParams(config.options, priceId),
          ...customerUpdate(config, priceId),
        };
        if (mode === 'subscription') {
          const { trials } = config;
          const days = priceOptions?.trialDays;
          const outcome = await oneSession({
            stripe: config.stripe,
            customer,
            newCustomer: created,
            uid,
            priceId,
            groupmates: groupmates(config.priceGroups, priceId),
            releaseClaim:
              trials === undefined
                ? undefined
                : groupTrial(trials, uid, priceId, groupmates(config.priceGroups, priceId)).release,
            params,
            trial:
              days === undefined || trials === undefined
                ? undefined
                : {
                    days,
                    withoutCard: priceOptions?.trialWithoutCard,
                    ...groupTrial(trials, uid, priceId, groupmates(config.priceGroups, priceId)),
                  },
            now: config.now ?? Date.now,
            sleep: config.sleep ?? pause,
            lifetimeMinutes: config.sessionLifetimeMinutes,
            abandonedAfterMs:
              config.cancelAbandonedAfterMinutes === undefined
                ? undefined
                : config.cancelAbandonedAfterMinutes * 60_000,
            onCancelFailed: (error) => {
              say({ code: 'abandoned_cancel_failed', ...faultEntry(error) });
            },
          });
          return outcome;
        }
        const { sessionLifetimeMinutes: minutes } = config;
        const sent =
          minutes === undefined
            ? params
            : { ...params, expires_at: sessionExpiry((config.now ?? Date.now)(), minutes) };
        return { session: await config.stripe.checkout.sessions.create(sent), reused: false };
      };
      const known = await ensureCustomer(config, uid);
      let sold;
      try {
        sold = await sell(known);
      } catch (error) {
        if (!isMissingCustomer(error)) throw error;
        const replacement = await replaceDeletedCustomer(config, uid, known.customerId);
        if (replacement === undefined) throw error;
        sold = await sell(replacement); // once: a second failure is answered as it is
      }
      if ('refused' in sold) return refuse(sold.refused, undefined, sold.status);
      const { session, reused } = sold;
      const refused = answerRefusal(session.livemode, stripeMode);
      if (refused !== undefined) return refuse(refused); // fail closed: only the exact mode of the key
      const value = handOut(session);
      if (value === undefined) return refuse('upstream_error');
      if (await isErased(config.erased, uid)) return refuse('user_erased'); // erased while this call ran: hand out nothing
      say({ code: reused ? 'session_reused' : 'session_created', mode });
      return { ok: true as const, value };
    } catch (error) {
      return refuse(isRejectedByStripe(error) ? 'upstream_rejected' : 'upstream_error', error);
    }
  };
}
