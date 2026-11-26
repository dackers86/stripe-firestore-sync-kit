/** What the callable functions share: the signed-in user first, then the settings, each refusal with a fixed code. */
import { HttpsError } from 'firebase-functions/v2/https';
import { readCallableSettings } from './params.js';
import { KitSettingError, type CallableSettings, type SettingName } from './settings.js';

export interface CallableRequest {
  readonly data: unknown;
  readonly auth?: { readonly uid: string } | undefined;
}

export type MisconfiguredEntry = { code: 'misconfigured'; setting: SettingName };

export type FunctionsCode =
  'unauthenticated' | 'invalid-argument' | 'failed-precondition' | 'unavailable' | 'aborted';

/** The user id from the verified sign-in. A caller without one is refused before any setting is read or anything is opened. */
export function signedIn(request: CallableRequest): string {
  const uid = request.auth?.uid;
  if (uid === undefined || uid === '') throw new HttpsError('unauthenticated', 'unauthenticated');
  return uid;
}

export function callableSettings(log: (entry: MisconfiguredEntry) => void): CallableSettings {
  try {
    return readCallableSettings();
  } catch (error) {
    if (!(error instanceof KitSettingError)) throw error;
    log({ code: 'misconfigured', setting: error.setting });
    throw new HttpsError('failed-precondition', 'misconfigured'); // the caller is not told which setting
  }
}

/** The request data as an object, or nothing to read from. */
export const fields = (data: unknown): Readonly<Record<string, unknown>> =>
  typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {};
