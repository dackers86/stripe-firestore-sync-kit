/**
 * Startup guard for the kit's Stripe API key: only a test-mode secret key is accepted. A live key, a restricted key, or anything
 * else throws, and the error message never contains the value that was passed in.
 */
const TEST_SECRET_KEY = /^sk_test_[A-Za-z0-9]{8,200}$/;

export function assertTestModeKey(key: unknown): asserts key is string {
  if (typeof key !== 'string' || !TEST_SECRET_KEY.test(key)) {
    throw new TypeError(
      'the Stripe API key must be a test-mode secret key (this kit refuses live keys)',
    );
  }
}

/** True only when a Stripe object says `livemode: false`. A missing, malformed or true value is not test mode: the check fails closed. */
export function isTestModeObject(livemode: unknown): boolean {
  return livemode === false;
}
