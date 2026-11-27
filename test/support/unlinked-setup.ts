import { createMemorySubscriptionStore } from '../../src/subscriptions/memory-store.js';
import {
  createSubscriptionHandlers,
  type SubscriptionSyncLog,
} from '../../src/subscriptions/sync.js';
import type { SubscriptionSnapshot, SubscriptionSource } from '../../src/subscriptions/types.js';
import { createMemoryUnlinkedStore } from '../../src/subscriptions/unlinked-memory-store.js';
import type { WebhookEvent } from '../../src/webhook/handler.js';

export const snap = (over: Partial<SubscriptionSnapshot> = {}): SubscriptionSnapshot => ({
  id: 'sub_test_1',
  customerId: 'cus_test_1',
  uid: undefined,
  status: 'active',
  priceIds: ['price_test_1'],
  currentPeriodEnd: 1_800_000_000,
  cancelAtPeriodEnd: false,
  created: 1_700_000_000,
  livemode: false,
  ...over,
});

export const event = (type: string, object: Record<string, unknown>): WebhookEvent =>
  ({ id: 'evt_test_1', type, data: { object } }) as unknown as WebhookEvent;
export const subEvent = (id = 'sub_test_1') => event('customer.subscription.updated', { id });
export const customerEvent = (id = 'cus_test_1', type = 'customer.updated') => event(type, { id });

export function setup() {
  /** What Stripe says now: a subscription by id, and which user each customer is linked to. */
  const stripe = new Map<string, SubscriptionSnapshot>();
  const links = new Map<string, string>();
  const source: SubscriptionSource = {
    retrieve: (id) => {
      const s = stripe.get(id);
      return Promise.resolve(
        s === undefined ? null : { ...s, uid: s.uid ?? links.get(s.customerId) },
      );
    },
  };
  const store = createMemorySubscriptionStore();
  const unlinked = createMemoryUnlinkedStore();
  const logs: SubscriptionSyncLog[] = [];
  const hooked: string[] = [];
  const clock = { ms: 1_000 };
  const options = {
    erased: false as const,
    source,
    store,
    unlinked,
    now: () => (clock.ms += 10),
    log: (e: SubscriptionSyncLog) => logs.push(e),
    afterWrite: (s: { id: string }) => {
      hooked.push(s.id);
      return Promise.resolve();
    },
  };
  const sub = createSubscriptionHandlers(options);
  return { stripe, links, store, unlinked, logs, hooked, options, sub, clock };
}
