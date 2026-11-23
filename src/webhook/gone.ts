/**
 * True when Stripe answered that the object does not exist (a 404 with the code `resource_missing`), for example a customer that was
 * deleted after the event was sent. Any other failure, including other 404s, is not "gone".
 */
export function isObjectGone(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const e = error as { code?: unknown; statusCode?: unknown; raw?: { code?: unknown } };
  const code = e.code ?? e.raw?.code;
  return code === 'resource_missing' && (e.statusCode === undefined || e.statusCode === 404);
}

/** The class of an error as a plain name (for example `StripeAPIError`), never its message. Anything unusual is `unknown`. */
export function errorClassOf(error: unknown): string {
  const name =
    typeof error === 'object' && error !== null ? (error as { name?: unknown }).name : undefined;
  return typeof name === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,60}$/.test(name) ? name : 'unknown';
}

/**
 * The code of an error (a Stripe error code such as `resource_missing`, or a Firestore status such as `10` or `resource-exhausted`) when it is a short plain
 * token or a small number, else undefined. Never the message and never anything that could hold an id.
 */
export function errorCodeOf(error: unknown): string | undefined {
  const code =
    typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  if (typeof code === 'number' && Number.isInteger(code) && code >= 0 && code < 1000)
    return String(code);
  return typeof code === 'string' && /^[A-Za-z0-9_.-]{1,40}$/.test(code) ? code : undefined;
}

/** The log fields for the code of an error: `{ errorCode }`, or nothing when the error has no plain code. */
export function errorCodeEntry(error: unknown): { errorCode?: string } {
  const errorCode = errorCodeOf(error);
  return errorCode === undefined ? {} : { errorCode };
}

/** Runs the call; resolves `undefined` when Stripe says the object is gone, and rethrows anything else. */
export async function orGone<T>(call: () => Promise<T>): Promise<T | undefined> {
  try {
    return await call();
  } catch (error) {
    if (isObjectGone(error)) return undefined;
    throw error;
  }
}
