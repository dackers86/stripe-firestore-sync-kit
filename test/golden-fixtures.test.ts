import { describe, expect, it } from 'vitest';
import { STRIPE_API_VERSION } from '../src/checkout/stripe-client.js';
import { createCatalogueHandlers } from '../src/catalogue/handlers.js';
import { createCustomerRecordHandlers } from '../src/customers/handlers.js';
import { createEntitlementHandlers } from '../src/entitlements/handlers.js';
import { createInvoiceHandlers } from '../src/invoices/handlers.js';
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
    erased: false,
    stripe: { paymentIntents: { retrieve: unused } },
    payments: { revision: () => Promise.resolve('absent'), apply: unused },
  }),
  ...createSessionHandlers({
    erased: false,
    stripe: { checkout: { sessions: { retrieve: unused } } },
    sessions: { revision: () => Promise.resolve('absent'), apply: unused },
  }),
  ...createFlagHandlers({
    erased: false,
    stripe: {
      charges: { retrieve: unused },
      disputes: { retrieve: unused },
      paymentIntents: { retrieve: unused },
      refunds: { retrieve: unused },
    },
    flags: {
      revision: () => Promise.resolve({ refund: 'absent', dispute: 'absent' }),
      applyFlags: unused,
    },
  }),
}).sort();
/** The customer record, tax ID, catalogue, entitlement and invoice types, read from their registries too. */
const RECORD_EVENT_TYPES = Object.keys({
  ...createCustomerRecordHandlers({
    erased: false,
    stripe: { customers: { retrieve: unused }, taxIds: { list: unused } },
    customers: { revision: unused, apply: unused, markDeleted: unused, applyTaxIds: unused },
  }),
  ...createCatalogueHandlers({
    stripe: { products: { retrieve: unused }, prices: { retrieve: unused } },
    catalogue: {
      applyProduct: unused,
      applyPrice: unused,
      productRevision: unused,
      priceRevision: unused,
      getProduct: unused,
      getPrice: unused,
    },
  }),
  ...createInvoiceHandlers({
    erased: false,
    stripe: { invoices: { retrieve: unused, createPreview: unused } },
    invoices: { revision: () => Promise.resolve('absent'), apply: unused },
  }),
  ...createEntitlementHandlers({
    erased: false,
    stripe: { customers: { retrieve: unused }, entitlements: { listActive: unused } },
    entitlements: { revision: unused, apply: unused, clearCustomer: unused },
  }),
}).sort();
const ALL_EVENT_TYPES = [
  ...new Set([...SUBSCRIPTION_EVENT_TYPES, ...PAYMENT_EVENT_TYPES, ...RECORD_EVENT_TYPES]),
];

describe('golden webhook-event fixtures', () => {
  it('holds one fixture for every subscription, payment, customer, catalogue, entitlement and invoice event type the handlers register, and nothing else', () => {
    expect(goldenFiles()).toEqual(ALL_EVENT_TYPES.map((t) => `${t}.json`).sort());
  });

  it('covers the checkout, payment, refund and dispute types', () => {
    expect(PAYMENT_EVENT_TYPES).toHaveLength(16);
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
    // A refund object has no livemode field of its own; the event's own flag (checked above) carries it.
    const own = (json['data'] as { object: { livemode?: unknown } }).object.livemode;
    if (own !== undefined || !type.includes('refund.')) expect(own).toBe(false);
  });

  it.each(ALL_EVENT_TYPES)('%s carries only made-up ids and no personal or card data', (type) => {
    const text = TEXT(type);
    for (const id of text.match(
      /\b(?:evt|sub|cus|in|si|price|prod|txi|pi|cs|ch|dp|re)_[A-Za-z0-9_]+/g,
    ) ?? [])
      expect(id).toMatch(/_test_/);
    expect(text).not.toMatch(/@|sk_(?:live|test)_|whsec_|rk_|pk_|"card"|"email"|"address"|"phone"/);
    // A product has a public name (catalogue text, not personal data); no other event carries one.
    if (!type.startsWith('product.')) expect(text).not.toContain('"name"');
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
      } else if (type.startsWith('refund.') || type === 'charge.refund.updated') {
        expect(object['id']).toMatch(/^(re|pyr)_[A-Za-z0-9_]{1,200}$/);
        expect(object['charge']).toBe('ch_test_0001');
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

  it('covers the customer, tax ID, catalogue, entitlement and invoice types', () => {
    expect(RECORD_EVENT_TYPES).toHaveLength(20);
    expect(RECORD_EVENT_TYPES).toContain('invoice.upcoming');
    expect(RECORD_EVENT_TYPES).toContain('customer.tax_id.deleted');
    expect(RECORD_EVENT_TYPES).toContain('entitlements.active_entitlement_summary.updated');
  });

  it.each(RECORD_EVENT_TYPES)(
    '%s names its object the way the handler reads it, with ids that pass the handler checks',
    (type) => {
      const object = (golden(type).json['data'] as { object: Record<string, unknown> }).object;
      if (type.startsWith('customer.tax_id.')) {
        expect(object['id']).toMatch(/^txi_[A-Za-z0-9_]{1,200}$/);
        expect(object['customer']).toBe('cus_test_0001');
      } else if (type.startsWith('customer.')) {
        expect(object['id']).toBe('cus_test_0001');
      } else if (type.startsWith('product.')) {
        expect(object['id']).toMatch(/^prod_[A-Za-z0-9_]{1,200}$/);
      } else if (type.startsWith('price.')) {
        expect(object['id']).toMatch(/^price_[A-Za-z0-9_]{1,200}$/);
        expect(object['product']).toBe('prod_test_0001');
      } else if (type.startsWith('invoice.')) {
        expect(object['id'] ?? 'in_test_0001').toMatch(/^in_[A-Za-z0-9_]{1,200}$/);
        expect(
          (
            object['parent'] as {
              subscription_details: { subscription: string; metadata: { uid: string } };
            }
          ).subscription_details,
        ).toMatchObject({ subscription: 'sub_test_0001', metadata: { uid: 'user_test_1' } });
      } else {
        expect(object['customer']).toBe('cus_test_0001');
      }
    },
  );

  it('sets the status word a reader expects for each event of a kind', () => {
    const status = (type: string) =>
      (golden(type).json['data'] as { object: { status: string } }).object.status;
    expect(status('payment_intent.succeeded')).toBe('succeeded');
    expect(status('payment_intent.processing')).toBe('processing');
    expect(status('payment_intent.payment_failed')).toBe('requires_payment_method');
    expect(status('payment_intent.canceled')).toBe('canceled');
    expect(status('charge.dispute.created')).toBe('needs_response');
    expect(status('charge.dispute.updated')).toBe('under_review');
    expect(status('charge.dispute.closed')).toBe('won');
  });
});
