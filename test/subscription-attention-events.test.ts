import { describe, expect, it } from 'vitest';
import { createMemorySubscriptionStore } from '../src/subscriptions/memory-store.js';
import { toSnapshot, type RetrievedSubscription } from '../src/subscriptions/stripe-source.js';
import { createSubscriptionHandlers } from '../src/subscriptions/sync.js';
import type { SubscriptionSource } from '../src/subscriptions/types.js';
import { eventBody } from './support/sign.js';

const FAILED_AT = 1_801_000_000;

const base: RetrievedSubscription = {
  id: 'sub_test_attention',
  status: 'active',
  livemode: false,
  cancel_at_period_end: false,
  metadata: { firebaseUid: 'user_1' },
  customer: 'cus_test_attention',
  items: {
    data: [{ current_period_end: 1_802_000_000, price: { id: 'price_test_1' }, quantity: 1 }],
  },
};

const attention = (): RetrievedSubscription => ({
  ...base,
  collection_details: {
    requires_attention: {
      reason: 'failed_invoice_finalization',
      failed_invoice_finalization: { invoice: 'in_test_failed', failed_at: FAILED_AT },
    },
  },
});

describe('the subscription handlers and the attention state', () => {
  function setup(current: () => RetrievedSubscription) {
    const store = createMemorySubscriptionStore();
    let fetches = 0;
    const source: SubscriptionSource = {
      retrieve: () => {
        fetches += 1;
        return Promise.resolve(toSnapshot(current()));
      },
    };
    const handlers = createSubscriptionHandlers({ source, store, erased: false });
    return { store, handlers, fetches: () => fetches };
  }
  const event = (type: string) => {
    const body = JSON.parse(eventBody({ id: `evt_${type.replace(/\W/g, '_')}`, type })) as Record<
      string,
      unknown
    >;
    return {
      ...body,
      type,
      data: {
        object: {
          id: 'in_test_failed',
          parent: { subscription_details: { subscription: base.id } },
        },
      },
    } as never;
  };

  it('fetches the subscription again on invoice.finalization_failed and stores the state, and again on invoice.finalized to clear it', async () => {
    let now: RetrievedSubscription = attention();
    const t = setup(() => now);
    await t.handlers['invoice.finalization_failed'](event('invoice.finalization_failed'));
    expect(t.store.get(base.id)?.requiresAttention?.invoiceId).toBe('in_test_failed');
    now = { ...base, collection_details: { requires_attention: null } };
    await t.handlers['invoice.finalized'](event('invoice.finalized'));
    expect(t.store.get(base.id)?.requiresAttention).toBeNull();
    expect(t.fetches()).toBe(2);
  });

  it('keeps the state from the fetch, never from the event body', async () => {
    const t = setup(() => base);
    const spoofed = event('invoice.finalization_failed') as { data: { object: object } };
    spoofed.data.object = {
      ...spoofed.data.object,
      collection_details: { requires_attention: { reason: 'failed_invoice_finalization' } },
    };
    await t.handlers['invoice.finalization_failed'](spoofed as never);
    expect(t.store.get(base.id)?.requiresAttention).toBeNull();
  });
});
