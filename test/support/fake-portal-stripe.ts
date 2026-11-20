import type { PortalSessionParams, PortalStripeClient } from '../../src/portal/types.js';

export interface FakePortalOptions {
  /** Make `billingPortal.sessions.create` reject with this error. */
  readonly failSession?: Error;
  /** What the fake session answers (defaults to a test-mode hosted page). */
  readonly session?: { readonly url: string | null; readonly livemode: unknown };
}

/** A fake Stripe client built at run time. It never touches the network and never sees a key. */
export function createFakePortalStripe(options: FakePortalOptions = {}) {
  const sessionCalls: PortalSessionParams[] = [];
  const client: PortalStripeClient = {
    billingPortal: {
      sessions: {
        create(params) {
          sessionCalls.push(params);
          if (options.failSession) return Promise.reject(options.failSession);
          const session = options.session ?? {
            url: 'https://billing.stripe.com/p/session/test_fake1',
            livemode: false,
          };
          return Promise.resolve({
            id: 'bps_test_fake1',
            url: session.url,
            livemode: session.livemode as boolean,
          });
        },
      },
    },
  };
  return { client, sessionCalls };
}
