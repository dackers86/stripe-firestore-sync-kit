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

/** Runs the call; resolves `undefined` when Stripe says the object is gone, and rethrows anything else. */
export async function orGone<T>(call: () => Promise<T>): Promise<T | undefined> {
  try {
    return await call();
  } catch (error) {
    if (isObjectGone(error)) return undefined;
    throw error;
  }
}
