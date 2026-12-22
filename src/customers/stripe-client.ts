import Stripe from 'stripe';
import { STRIPE_API_VERSION } from '../checkout/stripe-client.js';
import { HANDLER_STRIPE_TIMEOUT_MS } from '../stripe-timeout.js';
import { assertStripeApiKey, withKeyMode, type KeyedStripeClient } from '../api-key.js';
import type { CustomerRecordsStripeClient } from './types.js';

/** The most tax IDs one list call asks for: Stripe's largest page for this call. */
export const TAX_ID_LIST_LIMIT = 100;

/** The two Stripe calls the client makes, in Stripe's own shapes. A `Stripe` client fits it; tests use a fake. */
export interface CustomerRecordsApi {
  readonly customers: {
    retrieve(id: string): Promise<{
      readonly id: string;
      /** True on a deleted customer. Stripe's type is `void | true`; anything but true is not deleted. */
      readonly deleted?: unknown;
      readonly livemode?: boolean;
      readonly created?: number;
      readonly metadata?: Readonly<Record<string, string>> | null;
      readonly tax_exempt?: string | null;
    }>;
    listTaxIds(
      id: string,
      params: { readonly limit: number },
    ): Promise<{
      readonly data: readonly {
        readonly id: string;
        readonly type: string;
        readonly verification?: { readonly status?: string | null } | null;
      }[];
      readonly has_more: boolean;
    }>;
  };
}

/**
 * The customer record client over any API that has `customers.retrieve` and `customers.listTaxIds`. Only the fields the handlers keep are copied out:
 * email, name, phone and address are not, and of a tax ID only its id, type and verification status (never its value, verified name or address).
 */
export function createCustomerRecordsClient(api: CustomerRecordsApi): CustomerRecordsStripeClient {
  return {
    customers: {
      async retrieve(id) {
        const found = await api.customers.retrieve(id);
        if (found.deleted === true) return { id: found.id, deleted: true };
        return {
          id: found.id,
          ...(found.livemode === undefined ? {} : { livemode: found.livemode }),
          ...(found.created === undefined ? {} : { created: found.created }),
          metadata: found.metadata ?? null,
          tax_exempt: found.tax_exempt ?? null,
        };
      },
    },
    taxIds: {
      async list(customerId) {
        const page = await api.customers.listTaxIds(customerId, { limit: TAX_ID_LIST_LIMIT });
        return {
          data: page.data.map((taxId) => ({
            id: taxId.id,
            type: taxId.type,
            verification_status: taxId.verification?.status ?? null,
          })),
          hasMore: page.has_more,
        };
      },
    },
  };
}

/**
 * The Stripe client for the customer record handlers. A secret or restricted key of test or live mode is accepted and sets the client's `mode`; anything else throws before a
 * client exists, and the message never contains the value. No request is made until a call is used.
 */
export function createCustomerRecordsStripeClient(
  secretKey: unknown,
): CustomerRecordsStripeClient & KeyedStripeClient {
  assertStripeApiKey(secretKey);
  const stripe = new Stripe(secretKey, {
    apiVersion: STRIPE_API_VERSION,
    maxNetworkRetries: 2,
    timeout: HANDLER_STRIPE_TIMEOUT_MS,
  });
  return withKeyMode(
    secretKey,
    createCustomerRecordsClient({
      customers: {
        retrieve: (id) => stripe.customers.retrieve(id),
        listTaxIds: (id, params) => stripe.customers.listTaxIds(id, params),
      },
    }),
  );
}
