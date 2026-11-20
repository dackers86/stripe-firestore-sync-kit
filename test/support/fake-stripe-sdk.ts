/**
 * A stand-in for the `stripe` package, for the tests of the client wrappers. A test installs it with
 * `vi.mock('stripe', async () => ({ default: (await import('./support/fake-stripe-sdk.js')).FakeStripe }))`, then sets the resources the
 * wrapper reads (`sdk.resources.customers = { retrieve: vi.fn(...) }`). It records how the wrapper built the client and never touches a network.
 */
export interface FakeSdkState {
  /** The arguments of every `new Stripe(...)`. */
  constructed: unknown[][];
  /** The resources a wrapper reads from the client, by name. */
  resources: Record<string, unknown>;
}

export const sdk: FakeSdkState = { constructed: [], resources: {} };

export function resetSdk(): void {
  sdk.constructed = [];
  sdk.resources = {};
}

/** Used as `new Stripe(...)`: records the arguments and answers an object whose properties are the resources the test set. */
export function FakeStripe(...args: unknown[]): object {
  sdk.constructed.push(args);
  return new Proxy(
    {},
    { get: (_target, name) => (typeof name === 'string' ? sdk.resources[name] : undefined) },
  );
}
