import { checkedCustomerMetadata, type CustomerMetadata } from '../customers/extra-metadata.js';
import {
  checkedQuantities,
  type CustomerEmail,
  ensureCustomer,
  isMissingCustomer,
  replaceDeletedCustomer,
} from '../checkout/create-session.js';
import { STRIPE_API_VERSION } from '../checkout/stripe-client.js';
import { faultEntry, isRejectedByStripe } from '../stripe-fault.js';
import type { CheckoutMode, CustomerStore } from '../checkout/types.js';
import { paymentIntentIdempotencyKey } from './payment-key.js';
import type {
  PaymentSheetPrice,
  PaymentSheetStripeClient,
  PaymentSheetIntentParams,
} from './types.js';
import type { ErasedUserStore } from '../erasure/erased-types.js';
import { assertErasedStore, isErased } from '../erasure/is-erased.js';
import { isUserId } from '../user-id.js';
import { answerRefusal, clientMode } from '../mode.js';

/** Fixed answers. A refusal carries one of these codes and nothing else: no message, no value from the request. */
export type PaymentSheetErrorCode =
  | 'unauthenticated'
  /** The user was erased: the sign-in token is older than the erasure. */
  | 'user_erased'
  | 'invalid_request'
  | 'price_not_allowed'
  | 'price_not_supported'
  /** The payment of the last intent is still processing: no second intent is made. */
  | 'payment_pending'
  | 'upstream_error'
  /** Stripe refused the call in a way that trying again cannot fix: a revoked key, a key without the permission, or a request Stripe will not accept. */
  | 'upstream_rejected'
  | 'live_mode_refused'
  | 'mode_mismatch';

/** What the mobile app receives, and nothing else: the three values the platform payment sheet needs. */
export type PaymentSheetResult =
  | {
      readonly ok: true;
      /** The payment intent client secret. */
      readonly clientSecret: string;
      /** The secret of an ephemeral key for the user's own customer. */
      readonly ephemeralKeySecret: string;
      readonly customerId: string;
    }
  | { readonly ok: false; readonly code: PaymentSheetErrorCode };

/** A log line: a fixed code. Never a user id, price, customer, amount, key or message. */
export interface PaymentSheetLogEntry {
  readonly code: PaymentSheetErrorCode | 'payment_sheet_created';
  /** For a failed Stripe call: the class of the error (for example `StripePermissionError`), never its message. */
  readonly errorClass?: string;
  /** For a failed Stripe call: the code Stripe gave, when it is a short plain token. */
  readonly errorCode?: string;
}

export interface PaymentSheetConfigInput {
  readonly stripe: PaymentSheetStripeClient;
  /** The user-id to customer mapping. The customer is created or reused through it, as Checkout does. */
  readonly store: CustomerStore;
  /**
   * The price allowlist: each price id the kit may sell, with the mode it is sold in. The same map can be shared with the Checkout config. Only a price sold in
   * `payment` mode can be paid with the payment sheet here; a price sold in `subscription` mode is refused with `price_not_supported`.
   */
  readonly prices: Readonly<Record<string, CheckoutMode>>;
  /** Optional. The quantity of each price, chosen by the server: a whole number from 1 to 10000. A price without an entry is sold with a quantity of one. The request cannot set it. */
  readonly quantities?: Readonly<Record<string, number>>;
  /** Optional. Metadata added to each customer the kit creates, beside `firebaseUid`; give every function that creates customers the same value. */
  readonly customerMetadata?: CustomerMetadata;
  /**
   * Optional. Decides the email of a customer this function creates: it gets the user id and answers an email address, or nothing for a customer with no
   * email. The customer is made with the metadata only and the email is then set by an update, only when the customer has none; a failed update never stops
   * the sheet. It is asked only when a customer is made, and an email is never used to find or link a customer. An answer that is not an email address, or a
   * function that fails, answers `upstream_error` before Stripe is called. Give it the same function as the Checkout config.
   */
  readonly customerEmail?: CustomerEmail;
  /**
   * Optional. The erased-user store the erasure writes to. A user it marks is refused with `user_erased`, before anything is made and again before
   * anything is handed out, so a sign-in token issued before the erasure cannot start a payment. Without it nobody is refused for this.
   */
  readonly erased?: ErasedUserStore | false;
  /** The clock in milliseconds, for the idempotency window. Tests replace it. */
  readonly now?: () => number;
  readonly log?: (entry: PaymentSheetLogEntry) => void;
}

export type PaymentSheetConfig = PaymentSheetConfigInput;

/**
 * What the caller supplies. `uid` is the id of the signed-in user as the platform verified it (for a callable function, the auth context): it is
 * never read from the request data. Nothing else of the request is read: not an amount, a currency, a customer or a quantity.
 */
export interface PaymentSheetRequest {
  readonly uid: string | undefined;
  readonly priceId: unknown;
}

const PRICE_ID = /^price_[A-Za-z0-9_]{1,200}$/;
/** The largest amount Stripe accepts for one payment, in the smallest currency unit (eight digits). */
const MAX_AMOUNT = 99_999_999;

/** Checks the config and copies the allowlist, so editing the list passed in later cannot widen it. */
export function definePaymentSheetConfig(input: PaymentSheetConfigInput): PaymentSheetConfig {
  const stripe = input.stripe as Partial<PaymentSheetStripeClient> | undefined;
  if (
    typeof stripe?.customers?.create !== 'function' ||
    typeof stripe.prices?.retrieve !== 'function' ||
    typeof stripe.ephemeralKeys?.create !== 'function' ||
    typeof stripe.paymentIntents?.create !== 'function'
  ) {
    throw new TypeError(
      'stripe must provide customers.create, prices.retrieve, ephemeralKeys.create and paymentIntents.create',
    );
  }
  const store = input.store as Partial<CustomerStore> | undefined;
  if (typeof store?.get !== 'function' || typeof store.putIfAbsent !== 'function') {
    throw new TypeError('store must provide get and putIfAbsent');
  }
  const entries = Object.entries(input.prices as Readonly<Record<string, unknown>>);
  if (entries.length === 0) throw new TypeError('prices must list at least one price id');
  const prices: Record<string, CheckoutMode> = {};
  for (const [id, mode] of entries) {
    if (!PRICE_ID.test(id) || (mode !== 'payment' && mode !== 'subscription')) {
      throw new TypeError('prices must map price ids (price_...) to payment or subscription');
    }
    prices[id] = mode;
  }
  assertErasedStore(input.erased);
  if (input.customerEmail !== undefined && typeof input.customerEmail !== 'function')
    throw new TypeError('customerEmail must be a function');
  const customerMetadata = checkedCustomerMetadata(input.customerMetadata);
  const quantities = checkedQuantities(input.quantities);
  return {
    ...input,
    ...(customerMetadata === undefined ? {} : { customerMetadata }),
    ...(quantities === undefined ? {} : { quantities }),
    prices,
  };
}

/** The amount in the smallest currency unit for this price and quantity, or undefined when the price cannot be paid for with a payment intent. */
function amountOf(price: PaymentSheetPrice | null, quantity: number): number | undefined {
  if (price === null || price.recurring !== null) return undefined;
  const active: unknown = price.active;
  if (active !== true) return undefined;
  if ((price.transform_quantity ?? null) !== null) return undefined; // the amount is not unit_amount times quantity
  const unit: unknown = price.unit_amount;
  if (typeof unit !== 'number' || !Number.isInteger(unit) || unit < 1) return undefined;
  if (typeof price.currency !== 'string' || !/^[a-z]{3}$/.test(price.currency)) return undefined;
  const total = unit * quantity;
  return total <= MAX_AMOUNT ? total : undefined;
}

/** How many used intents of one window are stepped over before the call gives up. */
const MAX_INTENTS = 10;

/**
 * The payment intent of this request. A repeated idempotency key answers with the first response, so the intent is read again:
 * one that is paid or canceled cannot be paid, and a new one is asked for under a key that names it. Undefined after `MAX_INTENTS`; `pending` when the
 * intent is processing, which can still end in a payment, so no second intent is made beside it.
 */
async function openIntent(
  stripe: PaymentSheetStripeClient,
  params: PaymentSheetIntentParams,
  key: Parameters<typeof paymentIntentIdempotencyKey>[0],
) {
  let after: string | undefined;
  for (let attempt = 0; attempt < MAX_INTENTS; attempt += 1) {
    const intent = await stripe.paymentIntents.create(params, {
      idempotencyKey: paymentIntentIdempotencyKey(after === undefined ? key : { ...key, after }),
    });
    if (stripe.paymentIntents.retrieve === undefined) return intent;
    const { status } = await stripe.paymentIntents.retrieve(intent.id);
    if (status === 'processing') return 'pending';
    if (status !== 'succeeded' && status !== 'canceled') return intent;
    after = intent.id;
  }
  return undefined;
}

/**
 * Builds the payment sheet function for a mobile app: for a signed-in user it creates (or reuses) the Stripe customer mapped to that user, creates a payment
 * intent for an allowlisted one-off price, creates an ephemeral key for that customer, and returns the payment intent client secret, the ephemeral key
 * secret and the customer id, and nothing else. The amount and the currency come from the Stripe price and the quantity from the config, never from the
 * request; the customer comes from the store, keyed by the verified user id. The allowlist is checked before Stripe or the store is touched. No card data is
 * handled or stored. The function does no rate limiting: the caller applies it, for example per user.
 */
export function createPaymentSheet(
  input: PaymentSheetConfigInput,
): (request: PaymentSheetRequest) => Promise<PaymentSheetResult> {
  const config = definePaymentSheetConfig(input);
  const stripeMode = clientMode(config.stripe);
  const now = config.now ?? Date.now;

  const say = (entry: PaymentSheetLogEntry): void => {
    try {
      config.log?.(entry);
    } catch {
      /* a failing logger never changes an answer */
    }
  };
  const refuse = (code: PaymentSheetErrorCode, error?: unknown): PaymentSheetResult => {
    say({ code, ...(error === undefined ? {} : faultEntry(error)) });
    return { ok: false, code };
  };

  return async (request) => {
    const uid: unknown = request.uid;
    if (!isUserId(uid)) return refuse('unauthenticated');

    const priceId: unknown = request.priceId;
    if (typeof priceId !== 'string' || priceId === '') return refuse('invalid_request');
    const mode = Object.hasOwn(config.prices, priceId) ? config.prices[priceId] : undefined;
    if (mode === undefined) return refuse('price_not_allowed');
    if (mode !== 'payment') return refuse('price_not_supported');
    const quantity =
      config.quantities !== undefined && Object.hasOwn(config.quantities, priceId)
        ? (config.quantities[priceId] ?? 1)
        : 1;

    try {
      if (await isErased(config.erased, uid)) return refuse('user_erased');
      const price = await config.stripe.prices.retrieve(priceId);
      const priceLive: unknown = price?.livemode;
      const priceRefused = price === null ? undefined : answerRefusal(priceLive, stripeMode);
      if (priceRefused !== undefined) return refuse(priceRefused); // fail closed: only the exact mode of the key
      const amount = amountOf(price, quantity);
      if (price === null || amount === undefined) return refuse('price_not_supported');

      let { customerId } = await ensureCustomer(config, uid);
      const newKey = () =>
        config.stripe.ephemeralKeys.create(
          { customer: customerId },
          { apiVersion: STRIPE_API_VERSION },
        );
      let key;
      try {
        key = await newKey();
      } catch (error) {
        if (!isMissingCustomer(error)) throw error;
        const replacement = await replaceDeletedCustomer(config, uid, customerId);
        if (replacement === undefined) throw error;
        customerId = replacement.customerId;
        key = await newKey(); // once: a second failure is answered as it is
      }
      const keyLive: unknown = key.livemode;
      const keyRefused = answerRefusal(keyLive, stripeMode);
      if (keyRefused !== undefined) return refuse(keyRefused);
      const keySecret: unknown = key.secret;
      if (typeof keySecret !== 'string' || keySecret === '') return refuse('upstream_error');

      const intent = await openIntent(
        config.stripe,
        {
          amount,
          currency: price.currency,
          customer: customerId,
          automatic_payment_methods: { enabled: true },
          metadata: { firebaseUid: uid, kitPriceId: priceId, kitQuantity: String(quantity) },
        },
        { uid, priceId, customerId, amount, currency: price.currency, nowMs: now() },
      );
      if (intent === 'pending') return refuse('payment_pending');
      if (intent === undefined) return refuse('upstream_error');
      const intentLive: unknown = intent.livemode;
      const intentRefused = answerRefusal(intentLive, stripeMode);
      if (intentRefused !== undefined) return refuse(intentRefused);
      const clientSecret: unknown = intent.client_secret;
      if (typeof clientSecret !== 'string' || clientSecret === '') return refuse('upstream_error');

      if (await isErased(config.erased, uid)) return refuse('user_erased'); // erased while this call ran: hand out nothing
      say({ code: 'payment_sheet_created' });
      return { ok: true, clientSecret, ephemeralKeySecret: keySecret, customerId };
    } catch (error) {
      return refuse(isRejectedByStripe(error) ? 'upstream_rejected' : 'upstream_error', error);
    }
  };
}
