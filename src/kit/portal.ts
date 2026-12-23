/** One customer portal request: only the return page comes from the request. A customer is read for the signed-in user and never created. */
import {
  createFirestoreCustomerStore,
  createPortalSession,
  type createPortalStripeClient,
  type PortalErrorCode,
  type PortalLogEntry,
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

export interface PortalDeps {
  /** Called only once the user is signed in and the settings are good. */
  readonly database: () => Parameters<typeof createFirestoreCustomerStore>[0];
  readonly portal: typeof createPortalStripeClient;
  readonly log: (entry: PortalLogEntry | MisconfiguredEntry | AppCheckEntry) => void;
}

/** How each refusal of the library is answered. The Record makes the compiler check that every refusal has an answer. */
const ANSWER: Record<PortalErrorCode, FunctionsCode> = {
  unauthenticated: 'unauthenticated',
  user_erased: 'failed-precondition',
  invalid_request: 'invalid-argument',
  url_not_allowed: 'invalid-argument',
  no_customer: 'failed-precondition',
  live_mode_refused: 'failed-precondition',
  mode_mismatch: 'failed-precondition',
  upstream_error: 'unavailable',
  upstream_rejected: 'failed-precondition',
};

export async function answerPortal(
  request: CallableRequest,
  deps: PortalDeps,
): Promise<{ url: string }> {
  const uid = admit(request, deps.log);
  const settings = callableSettings(deps.log);
  const portal = createPortalSession({
    stripe: deps.portal(settings.apiKey),
    store: createFirestoreCustomerStore(deps.database()),
    returnUrls: settings.returnUrls,
    ...(settings.portalConfiguration === undefined
      ? {}
      : { configuration: settings.portalConfiguration }),
    log: deps.log,
  });
  const result = await portal({ uid, returnUrl: fields(request.data)['returnUrl'] });
  if (!result.ok) throw new HttpsError(ANSWER[result.code], result.code);
  return { url: result.url };
}
