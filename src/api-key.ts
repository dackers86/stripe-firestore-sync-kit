/**
 * The Stripe API keys the kit's clients take: a secret key or a restricted key, of test or live mode. The key decides the mode; there
 * is no setting for it. A publishable key, a signing secret or anything malformed throws, and the error message never contains the
 * value that was passed in.
 */
const API_KEY = /^(?:sk|rk)_(live|test)_[A-Za-z0-9]{8,200}$/;

export type StripeKeyMode = 'live' | 'test';

/** A Stripe client made from a key: `mode` is the mode of that key and cannot be changed. */
export interface KeyedStripeClient {
  readonly mode: StripeKeyMode;
}

/** The mode of a secret or restricted key. Throws a `TypeError` for anything else. */
export function stripeKeyMode(key: unknown): StripeKeyMode {
  const mode = typeof key === 'string' ? API_KEY.exec(key)?.[1] : undefined;
  if (mode !== 'live' && mode !== 'test') {
    throw new TypeError(
      'the Stripe API key must be a secret or restricted key; a publishable or malformed key is refused',
    );
  }
  return mode;
}

export function assertStripeApiKey(key: unknown): asserts key is string {
  stripeKeyMode(key);
}

/** Fixes the mode of the key on a client: the property is neither writable nor configurable. */
export function withKeyMode<Client extends object>(
  key: string,
  client: Client,
): Client & KeyedStripeClient {
  return Object.defineProperty(client, 'mode', {
    value: stripeKeyMode(key),
    enumerable: true,
    writable: false,
    configurable: false,
  }) as Client & KeyedStripeClient;
}
