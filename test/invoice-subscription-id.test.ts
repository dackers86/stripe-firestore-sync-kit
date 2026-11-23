import { describe, expect, it } from 'vitest';
import { subscriptionIdOf } from '../src/subscriptions/sync.js';
import { subscriptionRefOfInvoice } from '../src/invoices/subscription-ref.js';
import type { WebhookEvent } from '../src/webhook/handler.js';

const invoiceEvent = (object: Record<string, unknown>): WebhookEvent =>
  ({
    id: 'evt_test_1',
    type: 'invoice.paid',
    livemode: false,
    data: { object },
  }) as unknown as WebhookEvent;

const NEW_SHAPE = {
  id: 'in_test_1',
  parent: { subscription_details: { subscription: 'sub_test_new' } },
};
const OLD_SHAPE = { id: 'in_test_1', subscription: 'sub_test_old' };

describe('the subscription of an invoice, one helper for sync and the invoice handlers', () => {
  it('reads the current shape (parent.subscription_details.subscription)', () => {
    expect(subscriptionIdOf(invoiceEvent(NEW_SHAPE))).toBe('sub_test_new');
  });

  it('falls back to the older top-level invoice.subscription, as a string or an object with an id', () => {
    expect(subscriptionIdOf(invoiceEvent(OLD_SHAPE))).toBe('sub_test_old');
    expect(subscriptionIdOf(invoiceEvent({ subscription: { id: 'sub_test_obj' } }))).toBe(
      'sub_test_obj',
    );
  });

  it('prefers the current shape when both are present, and falls back when the nested part is empty', () => {
    expect(subscriptionIdOf(invoiceEvent({ ...NEW_SHAPE, subscription: 'sub_test_old' }))).toBe(
      'sub_test_new',
    );
    expect(
      subscriptionIdOf(
        invoiceEvent({ parent: { subscription_details: null }, subscription: 'sub_test_old' }),
      ),
    ).toBe('sub_test_old');
  });

  it('finds nothing when neither is there, and refuses an id that is not a subscription id', () => {
    expect(subscriptionIdOf(invoiceEvent({ id: 'in_test_1' }))).toBeUndefined();
    expect(subscriptionIdOf(invoiceEvent({ subscription: 'cus_test_1' }))).toBeUndefined();
    expect(subscriptionIdOf(invoiceEvent({ subscription: 42 }))).toBeUndefined();
  });

  it('is the same helper the invoice handlers use', () => {
    expect(subscriptionRefOfInvoice(NEW_SHAPE)).toBe('sub_test_new');
    expect(subscriptionRefOfInvoice(OLD_SHAPE)).toBe('sub_test_old');
    expect(subscriptionRefOfInvoice({})).toBeUndefined();
  });
});
