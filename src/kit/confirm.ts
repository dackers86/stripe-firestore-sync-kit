/** One confirm request: only the session id comes from the request. The user comes from the verified sign-in, the customer from the store. */
import {
  createCheckoutConfirmation,
  createFirestoreCustomerStore,
  createFirestoreErasedStore,
  createFirestorePaymentStore,
  createFirestoreSubscriptionStore,
  type ConfirmCheckoutErrorCode,
  type ConfirmCheckoutLogEntry,
  type createPaymentStripeClient,
  type createSessionStripeClient,
  type createStripeSubscriptionSource,
} from '@dacks_developer/stripe-firestore-sync-kit/lib';
import { HttpsError } from 'firebase-functions/v2/https';
import {
  admit,
  confirmSettings,
  fields,
  type AppCheckEntry,
  type CallableRequest,
  type FunctionsCode,
  type MisconfiguredEntry,
} from './callable.js';
import type { KitDatabase } from './wire.js';

export interface ConfirmDeps {
  /** Called only once the user is signed in and the settings are good. */
  readonly database: () => KitDatabase;
  readonly sessions: typeof createSessionStripeClient;
  readonly payments: typeof createPaymentStripeClient;
  readonly subscriptions: typeof createStripeSubscriptionSource;
  readonly log: (entry: ConfirmCheckoutLogEntry | MisconfiguredEntry | AppCheckEntry) => void;
}

/** How each refusal of the library is answered. The Record makes the compiler check that every refusal has an answer. */
const ANSWER: Record<ConfirmCheckoutErrorCode, FunctionsCode> = {
  unauthenticated: 'unauthenticated',
  user_erased: 'failed-precondition',
  invalid_request: 'invalid-argument',
  session_not_found: 'failed-precondition',
  session_not_complete: 'failed-precondition',
  not_a_subscription: 'failed-precondition',
  not_synced: 'failed-precondition',
  live_mode_refused: 'failed-precondition',
  mode_mismatch: 'failed-precondition',
  upstream_error: 'unavailable',
  upstream_rejected: 'failed-precondition',
};

export async function answerConfirm(
  request: CallableRequest,
  deps: ConfirmDeps,
): Promise<{ subscriptionId: string } | { paymentId: string }> {
  const uid = admit(request, deps.log);
  const settings = confirmSettings(deps.log);
  const db = deps.database();
  const confirm = createCheckoutConfirmation({
    stripe: deps.sessions(settings.apiKey),
    customers: createFirestoreCustomerStore(db),
    sync: {
      source: deps.subscriptions(settings.apiKey),
      store: createFirestoreSubscriptionStore(db),
      erased: createFirestoreErasedStore(db, { key: settings.erasedMarkKey }),
    },
    // Only with CONFIRM_PAYMENTS on: without it a payment session is answered `not_a_subscription`, as before.
    ...(settings.payments
      ? {
          payments: {
            stripe: deps.payments(settings.apiKey),
            payments: createFirestorePaymentStore(db),
          },
        }
      : {}),
    log: deps.log,
  });
  const result = await confirm({ uid, sessionId: fields(request.data)['sessionId'] });
  if (!result.ok) throw new HttpsError(ANSWER[result.code], result.code);
  return 'paymentId' in result
    ? { paymentId: result.paymentId }
    : { subscriptionId: result.subscriptionId };
}
