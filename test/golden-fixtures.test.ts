import { describe, expect, it } from 'vitest';
import { STRIPE_API_VERSION } from '../src/checkout/stripe-client.js';
import { createFlagHandlers } from '../src/payments/flag-handlers.js';
import { createPaymentHandlers } from '../src/payments/handlers.js';
import { createSessionHandlers } from '../src/payments/session-handlers.js';
import { SUBSCRIPTION_EVENT_TYPES } from '../src/subscriptions/sync.js';
import { golden, goldenFiles } from './support/golden.js';

const TEXT = (type: string) => golden(type).body;

/** The event types each payment-side handler registers, read from the registries themselves so a new type cannot go without a fixture. */
const unused = () => Promise.reject(new Error('not called'));
const PAYMENT_EVENT_TYPES = Object.keys({
  ...createPaymentHandlers({
    stripe: { paymentIntents: { retrieve: unused } },
    payments: { apply: unused },
  }),
  ...createSessionHandlers({
    stripe: { checkout: { sessions: { retrieve: unused } } },
    sessions: { apply: unused },
  }),
  ...createFlagHandlers({
    stripe: {
      charges: { retrieve: unused },
      disputes: { retrieve: unused },
      paymentIntents: { retrieve: unused },
    },
    flags: { applyFlags: unused },
  }),
}).sort();
const ALL_EVENT_TYPES = [...new Set([...SUBSCRIPTION_EVENT_TYPES, ...PAYMENT_EVENT_TYPES])];

describe('golden webhook-event fixtures', () => {
  it('holds one fixture for every subscription and payment event type the handlers register, and nothing else', () => {
    expect(goldenFiles()).toEqual(ALL_EVENT_TYPES.map((t) => `${t}.json`).sort());
  });

  it('covers the checkout, payment, refund and dispute types', () => {
    expect(PAYMENT_EVENT_TYPES).toHaveLength(11);
    expect(PAYMENT_EVENT_TYPES).toContain('charge.refunded');
    expect(PAYMENT_EVENT_TYPES).toContain('checkout.session.expired');
  });

  it.each(ALL_EVENT_TYPES)('%s is a well-formed test-mode event of its own type', (type) => {
    const { json, id } = golden(type);
    expect(json['object']).toBe('event');
    expect(json['type']).toBe(type);
    expect(json['livemode']).toBe(false);
    expect(json['api_version']).toBe(STRIPE_API_VERSION);
    expect(id).toMatch(/^evt_test_golden_[a-z_]+$/);
    expect(typeof json['created']).toBe('number');
    expect((json['data'] as { object: { livemode: unknown } }).object.livemode).toBe(false);
  });

  it.each(ALL_EVENT_TYPES)('%s carries only made-up ids and no personal or card data', (type) => {
    const text = TEXT(type);
    for (const id of text.match(/\b(?:evt|sub|cus|in|si|price|pi|cs|ch|dp)_[A-Za-z0-9_]+/g) ?? [])
      expect(id).toMatch(/_test_/);
    expect(text).not.toMatch(
      /@|sk_(?:live|test)_|whsec_|rk_|pk_|"card"|"email"|"name"|"address"|"phone"/,
    );
    expect(text).not.toMatch(/\b\d{12,}\b/);
  });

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

  it.each(PAYMENT_EVENT_TYPES)(
    '%s names its object the way the handler reads it, with ids that pass the handler checks',
    (type) => {
      const object = (golden(type).json['data'] as { object: Record<string, unknown> }).object;
      if (type.startsWith('payment_intent.')) {
        expect(object['id']).toMatch(/^pi_[A-Za-z0-9_]{1,200}$/);
        expect(object['id']).toBe('pi_test_0001');
      } else if (type === 'checkout.session.expired') {
        expect(object['id']).toMatch(/^cs_[A-Za-z0-9_]{1,200}$/);
        expect(object['status']).toBe('expired');
      } else if (type.startsWith('checkout.session.')) {
        expect(object['id']).toMatch(/^cs_[A-Za-z0-9_]{1,200}$/);
        expect(object['mode']).toBe('payment');
        expect(object['payment_intent']).toBe('pi_test_0001');
      } else if (type === 'charge.refunded') {
        expect(object['id']).toMatch(/^(ch|py)_[A-Za-z0-9_]{1,200}$/);
        expect(object['payment_intent']).toBe('pi_test_0001');
      } else {
        expect(object['id']).toMatch(/^(dp|du)_[A-Za-z0-9_]{1,200}$/);
        expect(object['payment_intent']).toBe('pi_test_0001');
      }
    },
  );

  it('sets the status word a reader expects for each event of a kind', () => {
    const status = (type: string) =>
      (golden(type).json['data'] as { object: { status: string } }).object.status;
    expect(status('payment_intent.succeeded')).toBe('succeeded');
    expect(status('payment_intent.payment_failed')).toBe('requires_payment_method');
    expect(status('payment_intent.canceled')).toBe('canceled');
    expect(status('charge.dispute.created')).toBe('needs_response');
    expect(status('charge.dispute.updated')).toBe('under_review');
    expect(status('charge.dispute.closed')).toBe('won');
  });
});
