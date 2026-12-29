import Stripe from 'stripe';
import { isMissing } from '../catalogue/stripe-client.js';
import { STRIPE_API_VERSION, checkoutSessionCalls, everyPage } from '../checkout/stripe-client.js';
import { assertStripeApiKey, withKeyMode, type KeyedStripeClient } from '../api-key.js';
import { CustomerSearchUnavailableError, isPermanentRefusal } from './search-unavailable.js';
import type { BillingStripeClient, ErasureStripeClient } from './types.js';

/** A cancellation ends at once: no final invoice, and no credit for the time that is left. */
const AT_ONCE = { invoice_now: false, prorate: false } as const;

/** The text entries of a customer's metadata, for the erasure to compare with the app's `customerMetadata`; it is never logged or stored. */
function textMetadata(metadata: unknown): Record<string, string> {
  return Object.fromEntries(
    Object.entries((metadata ?? {}) as Record<string, unknown>).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  );
}

/**
 * The Stripe client of the erasure and of the user-deleted handler. A secret or restricted key of test or live mode is accepted and sets the
 * client's `mode`; anything else throws before a client exists, and the message never contains the value. No request is made here:
 * the client only talks to Stripe when a call is used. For the customer deletion, a customer that Stripe no longer has (`resource_missing`)
 * counts as deleted, so a repeat is harmless. Any other failure rejects.
 */
export function createErasureStripeClient(
  secretKey: unknown,
): ErasureStripeClient & BillingStripeClient & KeyedStripeClient {
  assertStripeApiKey(secretKey);
  const stripe = new Stripe(secretKey, { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 2 });
  const sessions = checkoutSessionCalls(stripe);
  return withKeyMode(secretKey, {
    customers: {
      async del(id: string) {
        try {
          const done = await stripe.customers.del(id);
          return { id: done.id, deleted: done.deleted };
        } catch (error) {
          if (isMissing(error)) return { id, deleted: true };
          throw error;
        }
      },
      async retrieve(id: string) {
        const customer: { deleted?: unknown; metadata?: unknown } =
          await stripe.customers.retrieve(id);
        if (customer.deleted === true) return { deleted: true };
        return { deleted: false, metadata: textMetadata(customer.metadata) };
      },
      async findByFirebaseUid(uid: string) {
        // Stripe's search syntax: a quoted value, with a backslash before a quote or a backslash inside it
        const value = uid.replace(/[\\"]/g, '\\$&');
        const found = await everyPage(
          stripe.customers.search({ query: `metadata["firebaseUid"]:"${value}"`, limit: 100 }),
        ).catch((error: unknown) => {
          // Stripe does not offer the search everywhere, and a restricted key may not read customers: a refusal that a retry cannot change is told apart from a temporary fault
          throw isPermanentRefusal(error) ? new CustomerSearchUnavailableError() : error;
        });
        // Stripe's `:` match is not exact (it ignores case), and user ids are case sensitive, so only a customer whose metadata is exactly the user id counts
        return found
          .filter((customer) => {
            const metadata = customer.metadata as unknown as Record<string, string> | undefined;
            return metadata?.['firebaseUid'] === uid;
          })
          .map((customer) => ({ id: customer.id, metadata: textMetadata(customer.metadata) }));
      },
    },
    checkout: { sessions: { list: sessions.list, expire: sessions.expire } },
    subscriptionSchedules: {
      async list({ customer }: { readonly customer: string }) {
        const found = await everyPage(stripe.subscriptionSchedules.list({ customer, limit: 100 }));
        return found.map((s) => ({ id: s.id, status: s.status }));
      },
      cancel: (id: string) => stripe.subscriptionSchedules.cancel(id, AT_ONCE),
    },
    subscriptions: {
      async list({ customer }: { readonly customer: string }) {
        const found = await everyPage(
          stripe.subscriptions.list({ customer, status: 'all', limit: 100 }),
        );
        return found.map((s) => ({ id: s.id, status: s.status }));
      },
      cancel: (id: string) => stripe.subscriptions.cancel(id, AT_ONCE),
    },
  });
}
