/**
 * The guard of what must only ever run in test mode (the repository's integration tests): only a test-mode secret key is accepted.
 * A live key, a restricted key or anything else throws, and the error message never contains the value that was passed in. The
 * kit's own Stripe clients take keys of both modes (see `api-key.ts`).
 */
const TEST_SECRET_KEY = /^sk_test_[A-Za-z0-9]{8,200}$/;

export function assertTestModeKey(key: unknown): asserts key is string {
  if (typeof key !== 'string' || !TEST_SECRET_KEY.test(key)) {
    throw new TypeError('the Stripe API key must be a test-mode secret key');
  }
}
