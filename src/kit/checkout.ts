/** One Checkout request: the price and the return pages come from the request, everything else from the verified sign-in and the settings. */
import {
  createCheckoutSession,
  createFirestoreCustomerStore,
  type CheckoutErrorCode,
  type CheckoutLogEntry,
  type createStripeClient,
} from '@dacks_developer/stripe-firestore-sync-kit/lib';
import { HttpsError } from 'firebase-functions/v2/https';
import {
  admit,
  callableSettings,
  checkoutOptions,
  fields,
  type AppCheckEntry,
  type CallableRequest,
  type FunctionsCode,
  type MisconfiguredEntry,
} from './callable.js';
import type { CallableSettings, CheckoutOptions } from './settings.js';

export interface CheckoutDeps {
  /** Called only once the user is signed in and the settings are good. */
  readonly database: () => Parameters<typeof createFirestoreCustomerStore>[0];
  readonly checkout: typeof createStripeClient;
  readonly log: (entry: CheckoutLogEntry | MisconfiguredEntry | AppCheckEntry) => void;
}

type PriceOptions = NonNullable<Parameters<typeof createCheckoutSession>[0]['options']>;

/** The library's per-price options that the two switches set for every price, or none when both are off. */
function priceOptions(
  prices: CallableSettings['prices'],
  switches: CheckoutOptions,
): PriceOptions | undefined {
  const own: { automaticTax?: boolean; allowPromotionCodes?: boolean } = {};
  if (switches.automaticTax) own.automaticTax = true;
  if (switches.allowPromotionCodes) own.allowPromotionCodes = true;
  if (Object.keys(own).length === 0) return undefined;
  return Object.fromEntries(Object.keys(prices).map((priceId) => [priceId, own]));
}

/** How each refusal of the library is answered. The Record makes the compiler check that every refusal has an answer. */
const ANSWER: Record<CheckoutErrorCode, FunctionsCode> = {
  unauthenticated: 'unauthenticated',
  user_erased: 'failed-precondition',
  invalid_request: 'invalid-argument',
  url_not_allowed: 'invalid-argument',
  price_not_allowed: 'failed-precondition',
  price_not_supported: 'failed-precondition',
  already_subscribed: 'failed-precondition',
  invalid_price_options: 'failed-precondition',
  live_mode_refused: 'failed-precondition',
  mode_mismatch: 'failed-precondition',
  upstream_error: 'unavailable',
  upstream_rejected: 'failed-precondition',
  session_conflict: 'aborted',
  payment_pending: 'failed-precondition',
};

export async function answerCheckout(
  request: CallableRequest,
  deps: CheckoutDeps,
): Promise<{ url: string }> {
  const uid = admit(request, deps.log);
  const settings = callableSettings(deps.log);
  const options = priceOptions(settings.prices, checkoutOptions(deps.log));
  const checkout = createCheckoutSession({
    stripe: deps.checkout(settings.apiKey),
    store: createFirestoreCustomerStore(deps.database()),
    prices: settings.prices,
    ...(options === undefined ? {} : { options }),
    successUrls: settings.successUrls,
    cancelUrls: settings.cancelUrls,
    log: deps.log,
  });
  const data = fields(request.data);
  const result = await checkout({
    uid,
    priceId: data['priceId'],
    successUrl: data['successUrl'],
    cancelUrl: data['cancelUrl'],
  });
  if (!result.ok)
    throw new HttpsError(
      ANSWER[result.code],
      result.code,
      result.status === undefined ? undefined : { status: result.status },
    );
  return { url: result.url };
}
