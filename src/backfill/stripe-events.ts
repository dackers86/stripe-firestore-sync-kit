import Stripe from 'stripe';
import { STRIPE_API_VERSION } from '../checkout/stripe-client.js';
import { assertStripeApiKey, withKeyMode, type KeyedStripeClient } from '../api-key.js';
import { HANDLER_STRIPE_TIMEOUT_MS } from '../stripe-timeout.js';
import type { EventsApi, EventsListParams, EventsPage } from './backfill.js';
import type { EventRetrieveApi } from '../webhook/replay-queued.js';

/** The one Stripe call the events source makes: any client with `events.list` fits. */
export interface EventsListClient {
  readonly events: {
    list(params: {
      types: string[];
      created: { gte: number; lte?: number };
      delivery_success?: boolean;
      starting_after?: string;
      ending_before?: string;
      limit: number;
    }): Promise<{ readonly data: readonly object[]; readonly has_more: boolean }>;
  };
}

/** An events source over any client that has `events.list`. Stripe errors are thrown as they are; the backfill replaces them with a fixed message. */
export function createEventsApi(client: EventsListClient): EventsApi {
  return {
    async list(params: EventsListParams): Promise<EventsPage> {
      const page = await client.events.list({
        types: [...params.types],
        created: {
          gte: params.created.gte,
          ...(params.created.lte === undefined ? {} : { lte: params.created.lte }),
        },
        ...(params.delivery_success === undefined
          ? {}
          : { delivery_success: params.delivery_success }),
        ...(params.starting_after === undefined ? {} : { starting_after: params.starting_after }),
        ...(params.ending_before === undefined ? {} : { ending_before: params.ending_before }),
        limit: params.limit,
      });
      return { data: page.data as readonly Record<string, unknown>[], has_more: page.has_more };
    },
  };
}

/**
 * The events source over the real Stripe API. Like the checkout client it takes a secret or restricted key, whose mode becomes `mode`, throws before a client exists for anything else, and makes no request until `list` or `retrieve` is called.
 * `retrieve` fetches one event by its id, for `createQueuedEventReplay`.
 */
export function createStripeEventsApi(
  secretKey: unknown,
): EventsApi & EventRetrieveApi & KeyedStripeClient {
  assertStripeApiKey(secretKey);
  const stripe = new Stripe(secretKey, {
    apiVersion: STRIPE_API_VERSION,
    maxNetworkRetries: 2,
    timeout: HANDLER_STRIPE_TIMEOUT_MS,
  });
  return withKeyMode(secretKey, {
    ...createEventsApi({
      events: {
        list: (params) => stripe.events.list(params),
      },
    }),
    async retrieve(id: string): Promise<Record<string, unknown>> {
      return (await stripe.events.retrieve(id)) as unknown as Record<string, unknown>;
    },
  });
}
