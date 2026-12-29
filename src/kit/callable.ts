/** What the callable functions share: the signed-in user first, then App Check, then the settings, each refusal with a fixed code. */
import { HttpsError } from 'firebase-functions/v2/https';
import {
  readAppCheckEnforced,
  readCallableSettings,
  readCheckoutOptions,
  readConfirmSettings,
  readInstanceCap,
} from './params.js';
import {
  KitSettingError,
  type CallableSettings,
  type CheckoutOptions,
  type ConfirmSettings,
  type SettingName,
} from './settings.js';

export interface CallableRequest {
  readonly data: unknown;
  readonly auth?: { readonly uid: string } | undefined;
  /** Set by Firebase only when the App Check token of the call was verified. */
  readonly app?: object | undefined;
}

export type MisconfiguredEntry = { code: 'misconfigured'; setting: SettingName };

export type FunctionsCode =
  'unauthenticated' | 'invalid-argument' | 'failed-precondition' | 'unavailable' | 'aborted';

/** The user id from the verified sign-in. A caller without one is refused before any setting is read or anything is opened. */
function signedIn(request: CallableRequest): string {
  const uid = request.auth?.uid;
  if (uid === undefined || uid === '') throw new HttpsError('unauthenticated', 'unauthenticated');
  return uid;
}

export type AppCheckEntry = { code: 'app_check_refused' };

function orMisconfigured<Value>(log: (entry: MisconfiguredEntry) => void, run: () => Value): Value {
  try {
    return run();
  } catch (error) {
    if (!(error instanceof KitSettingError)) throw error;
    log({ code: 'misconfigured', setting: error.setting });
    throw new HttpsError('failed-precondition', 'misconfigured'); // the caller is not told which setting
  }
}

/**
 * -> the user id of a call that may go on. With App Check on, a call whose token is missing or was not verified is refused. The setting is
 * read here, on each call, and not given to `onCall` as `enforceAppCheck`: that is read while the function loads, and takes a wrong value for off.
 */
export function admit(
  request: CallableRequest,
  log: (entry: MisconfiguredEntry | AppCheckEntry) => void,
): string {
  const uid = signedIn(request);
  if (orMisconfigured(log, readAppCheckEnforced) && request.app === undefined) {
    log({ code: 'app_check_refused' });
    throw new HttpsError('unauthenticated', 'unauthenticated');
  }
  orMisconfigured(log, readInstanceCap);
  return uid;
}

export function callableSettings(log: (entry: MisconfiguredEntry) => void): CallableSettings {
  return orMisconfigured(log, readCallableSettings);
}

/** The settings of the optional confirm function. */
export function confirmSettings(log: (entry: MisconfiguredEntry) => void): ConfirmSettings {
  return orMisconfigured(log, readConfirmSettings);
}

/** The checkout switches; only the checkout function asks for them. */
export function checkoutOptions(log: (entry: MisconfiguredEntry) => void): CheckoutOptions {
  return orMisconfigured(log, readCheckoutOptions);
}

/** The request data as an object, or nothing to read from. */
export const fields = (data: unknown): Readonly<Record<string, unknown>> =>
  typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {};
