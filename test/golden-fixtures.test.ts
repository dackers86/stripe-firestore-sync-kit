import { describe, expect, it } from 'vitest';
import { STRIPE_API_VERSION } from '../src/checkout/stripe-client.js';
import { SUBSCRIPTION_EVENT_TYPES } from '../src/subscriptions/sync.js';
import { golden, goldenFiles } from './support/golden.js';

const TEXT = (type: string) => golden(type).body;

describe('golden webhook-event fixtures', () => {
  it('holds one fixture for every subscription event type the sync handles, and nothing else yet', () => {
    expect(goldenFiles()).toEqual(SUBSCRIPTION_EVENT_TYPES.map((t) => `${t}.json`).sort());
  });

  it.each(SUBSCRIPTION_EVENT_TYPES)(
    '%s is a well-formed test-mode event of its own type',
    (type) => {
      const { json, id } = golden(type);
      expect(json['object']).toBe('event');
      expect(json['type']).toBe(type);
      expect(json['livemode']).toBe(false);
      expect(json['api_version']).toBe(STRIPE_API_VERSION);
      expect(id).toMatch(/^evt_test_golden_[a-z_]+$/);
      expect(typeof json['created']).toBe('number');
      expect((json['data'] as { object: { livemode: unknown } }).object.livemode).toBe(false);
    },
  );

  it.each(SUBSCRIPTION_EVENT_TYPES)(
    '%s carries only made-up ids and no personal or card data',
    (type) => {
      const text = TEXT(type);
      for (const id of text.match(/\b(?:evt|sub|cus|in|si|price)_[A-Za-z0-9_]+/g) ?? [])
        expect(id).toMatch(/_test_/);
      expect(text).not.toMatch(
        /@|sk_(?:live|test)_|whsec_|rk_|pk_|"card"|"email"|"name"|"address"|"phone"/,
      );
      expect(text).not.toMatch(/\b\d{12,}\b/);
    },
  );

  it('names its subscription the way the sync reads it: as the object for a subscription event and under parent for an invoice', () => {
    for (const type of SUBSCRIPTION_EVENT_TYPES) {
      const object = (golden(type).json['data'] as { object: Record<string, unknown> }).object;
      if (type.startsWith('customer.subscription.')) expect(object['id']).toBe('sub_test_0001');
      else
        expect(
          (object['parent'] as { subscription_details: { subscription: string } })
            .subscription_details.subscription,
        ).toBe('sub_test_0001');
    }
  });
});
