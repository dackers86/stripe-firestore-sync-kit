import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFlagStripeClient } from '../src/payments/flag-stripe-client.js';
import { resetSdk, sdk } from './support/fake-stripe-sdk.js';

vi.mock('stripe', async () => ({
  default: (await import('./support/fake-stripe-sdk.js')).FakeStripe,
}));

// Key-shaped values are built at run time so that no file contains one.
const TEST_KEY = 'sk_' + 'test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';

beforeEach(resetSdk);

const invoice = {
  id: 'in_fake1',
  status: 'paid',
  amount_due: 1200,
  amount_paid: 1200,
  currency: 'gbp',
  livemode: false,
  created: 1_800_000_000,
  customer: 'cus_fake1',
  parent: { subscription_details: { subscription: 'sub_fake1', metadata: { firebaseUid: 'u1' } } },
};

describe('createFlagStripeClient: the invoice of a payment', () => {
  it('lists the invoice payments of the payment intent, then fetches the invoice', async () => {
    const list = vi.fn().mockResolvedValue({ data: [{ invoice: 'in_fake1' }] });
    const retrieve = vi.fn().mockResolvedValue(invoice);
    sdk.resources['invoicePayments'] = { list };
    sdk.resources['invoices'] = { retrieve };
    const found = await createFlagStripeClient(TEST_KEY).invoices?.forPayment('pi_fake1');
    expect(list).toHaveBeenCalledWith({
      payment: { type: 'payment_intent', payment_intent: 'pi_fake1' },
      limit: 1,
    });
    expect(retrieve).toHaveBeenCalledWith('in_fake1');
    expect(found).toMatchObject({ id: 'in_fake1', subscription_metadata: { firebaseUid: 'u1' } });
  });

  it('accepts an expanded invoice object, and answers null when the payment paid no invoice', async () => {
    sdk.resources['invoicePayments'] = {
      list: vi
        .fn()
        .mockResolvedValueOnce({ data: [{ invoice: { id: 'in_fake1' } }] })
        .mockResolvedValueOnce({ data: [] }),
    };
    const retrieve = vi.fn().mockResolvedValue(invoice);
    sdk.resources['invoices'] = { retrieve };
    const client = createFlagStripeClient(TEST_KEY);
    expect(await client.invoices?.forPayment('pi_fake1')).toMatchObject({ id: 'in_fake1' });
    expect(await client.invoices?.forPayment('pi_fake2')).toBeNull();
    expect(retrieve).toHaveBeenCalledTimes(1);
  });
});

describe('createFlagStripeClient: the refund', () => {
  it('fetches a refund by id and copies out only its ids and status', async () => {
    const retrieve = vi.fn().mockResolvedValue({
      id: 're_fake1',
      charge: 'ch_fake1',
      payment_intent: { id: 'pi_fake1' },
      status: 'failed',
      amount: 500,
      reason: 'must-not-travel',
    });
    sdk.resources['refunds'] = { retrieve };
    const result = await createFlagStripeClient(TEST_KEY).refunds?.retrieve('re_fake1');
    expect(retrieve).toHaveBeenCalledWith('re_fake1');
    expect(result).toEqual({
      id: 're_fake1',
      charge: 'ch_fake1',
      payment_intent: 'pi_fake1',
      status: 'failed',
    });
  });
});
