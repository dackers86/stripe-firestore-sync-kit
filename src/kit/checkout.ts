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
  fields,
  type AppCheckEntry,
  type CallableRequest,
  type FunctionsCode,
  type MisconfiguredEntry,
} from './callable.js';

export interface CheckoutDeps {
  /** Called only once the user is signed in and the settings are good. */
  readonly database: () => Parameters<typeof createFirestoreCustomerStore>[0];
  readonly checkout: typeof createStripeClient;
  readonly log: (entry: CheckoutLogEntry | MisconfiguredEntry | AppCheckEntry) => void;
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
  const checkout = createCheckoutSession({
    stripe: deps.checkout(settings.apiKey),
    store: createFirestoreCustomerStore(deps.database()),
    prices: settings.prices,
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
