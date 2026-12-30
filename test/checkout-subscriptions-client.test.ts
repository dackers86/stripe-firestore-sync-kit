import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createStripeClient } from '../src/checkout/stripe-client.js';
import { resetSdk, sdk } from './support/fake-stripe-sdk.js';

vi.mock('stripe', async () => ({
  default: (await import('./support/fake-stripe-sdk.js')).FakeStripe,
}));

// Key-shaped values are built at run time so that no file contains one.
const TEST_KEY = 'sk_' + 'test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';

beforeEach(resetSdk);

/** A list as the library returns it: all its pages are read through `autoPagingToArray`. */
const paged = (found: unknown[]) => {
  const autoPagingToArray = vi.fn().mockResolvedValue(found);
  return { list: vi.fn(() => ({ autoPagingToArray })), autoPagingToArray };
};
const asked = { customer: 'cus_fake1', price: 'price_fake1' };

describe('createStripeClient: the subscriptions of a customer to one price', () => {
  it('lists them in every status, every page, and copies out only the id and status of each', async () => {
    const subscriptions = paged([
      { id: 'sub_fake1', status: 'active', metadata: { secret: 'x' }, latest_invoice: 'in_1' },
      { id: 'sub_fake2', status: 'canceled', customer: 'cus_fake1' },
    ]);
    sdk.resources['subscriptions'] = subscriptions;
    const result = await createStripeClient(TEST_KEY).subscriptions.list(asked);
    expect(subscriptions.list).toHaveBeenCalledWith({ ...asked, status: 'all', limit: 100 });
    expect(subscriptions.autoPagingToArray).toHaveBeenCalledWith({ limit: 10_000 });
    expect(result).toEqual([
      { id: 'sub_fake1', status: 'active' },
      { id: 'sub_fake2', status: 'canceled' },
    ]);
  });

  it('lets an error from Stripe through', async () => {
    const failure = new Error('network down');
    sdk.resources['subscriptions'] = {
      list: () => ({ autoPagingToArray: () => Promise.reject(failure) }),
    };
    await expect(createStripeClient(TEST_KEY).subscriptions.list(asked)).rejects.toBe(failure);
  });
});

describe('createStripeClient: the Checkout Sessions of a customer', () => {
  const session = {
    id: 'cs_test_fake1',
    status: 'open',
    url: 'https://checkout.stripe.com/c/pay/cs_test_fake1',
    livemode: false,
    created: 5,
    metadata: { firebaseUid: 'user_1' },
    subscription: { id: 'sub_fake1' },
    customer_details: { email: 'x' },
  };

  it('lists every page and copies out only what the kit reads', async () => {
    const sessions = paged([session, { ...session, id: 'cs_2', subscription: null }]);
    sdk.resources['checkout'] = { sessions };
    const result = await createStripeClient(TEST_KEY).checkout.sessions.list({
      customer: 'cus_fake1',
    });
    expect(sessions.list).toHaveBeenCalledWith({ customer: 'cus_fake1', limit: 100 });
    expect(sessions.autoPagingToArray).toHaveBeenCalledWith({ limit: 10_000 });
    const { id, status, url, livemode, created, metadata } = session;
    const kept = { id, status, url, livemode, created, metadata, subscription: 'sub_fake1' };
    expect(result).toEqual([kept, { ...kept, id: 'cs_2', subscription: null }]);
  });

  it('refuses a list that is too long to read in full, for both lists', async () => {
    const long = Array.from({ length: 10_000 }, () => session);
    sdk.resources['checkout'] = { sessions: paged(long) };
    sdk.resources['subscriptions'] = paged(long);
    const client = createStripeClient(TEST_KEY);
    await expect(client.checkout.sessions.list({ customer: 'cus_fake1' })).rejects.toThrow(
      'too long',
    );
    await expect(client.subscriptions.list(asked)).rejects.toThrow('too long');
  });

  it('expires a session, changes its metadata and sends the idempotency key with a create', async () => {
    const sessions = {
      expire: vi.fn().mockResolvedValue({}),
      update: vi.fn().mockResolvedValue({}),
      create: vi.fn().mockResolvedValue({}),
    };
    sdk.resources['checkout'] = { sessions };
    const client = createStripeClient(TEST_KEY);
    await client.checkout.sessions.expire('cs_test_fake1');
    await client.checkout.sessions.update('cs_test_fake1', { metadata: { trialPriceId: '' } });
    await client.checkout.sessions.create({ line_items: [] } as never, { idempotencyKey: 'k' });
    expect(sessions.expire).toHaveBeenCalledWith('cs_test_fake1');
    expect(sessions.update).toHaveBeenCalledWith('cs_test_fake1', {
      metadata: { trialPriceId: '' },
    });
    expect(sessions.create).toHaveBeenCalledWith({ line_items: [] }, { idempotencyKey: 'k' });
  });
});

describe('createStripeClient: a subscription waiting for its first payment', () => {
  /** A subscription as Stripe answers it now: the payments of the invoice are listed, the invoice carries no payment intent. */
  const waiting = (payments: unknown[], status = 'incomplete') => ({
    id: 'sub_fake1',
    status,
    created: 1_700_000_000,
    latest_invoice: { id: 'in_1', payments: { data: payments } },
  });
  const open = (intent: unknown) => ({
    status: 'open',
    payment: { type: 'payment_intent', payment_intent: intent },
  });
  const sdkWith = (subscription: unknown, intentStatus: string | null, cancels: string[] = []) => {
    const retrieve = vi.fn().mockResolvedValue(subscription);
    sdk.resources['subscriptions'] = {
      retrieve,
      cancel: vi.fn(() => {
        cancels.push('subscription');
        return Promise.resolve({});
      }),
    };
    sdk.resources['paymentIntents'] = {
      retrieve: vi.fn().mockResolvedValue({ status: intentStatus }),
      cancel: vi.fn((id: string) => {
        cancels.push(id);
        return Promise.resolve({});
      }),
    };
    return retrieve;
  };

  it('reads when it was made and the status of the open payment of its first invoice', async () => {
    const retrieve = sdkWith(waiting([open('pi_1')]), 'processing');
    const read = await createStripeClient(TEST_KEY).subscriptions.firstPayment?.('sub_fake1');
    expect(retrieve).toHaveBeenCalledWith('sub_fake1', { expand: ['latest_invoice.payments'] });
    expect(read).toEqual({ created: 1_700_000_000, paymentStatus: 'processing' });
  });

  it('reads an intent that Stripe sent expanded, too', async () => {
    sdkWith(waiting([open({ id: 'pi_1' })]), 'requires_payment_method');
    expect(await createStripeClient(TEST_KEY).subscriptions.firstPayment?.('sub_fake1')).toEqual({
      created: 1_700_000_000,
      paymentStatus: 'requires_payment_method',
    });
  });

  it('answers no payment when there is no open payment intent, or more than one, or the invoice was not expanded', async () => {
    for (const found of [
      waiting([]),
      waiting([{ status: 'paid', payment: { type: 'payment_intent', payment_intent: 'pi_1' } }]),
      waiting([{ status: 'open', payment: { type: 'charge', charge: 'ch_1' } }]),
      waiting([open('pi_1'), open('pi_2')]),
      { ...waiting([]), latest_invoice: 'in_1' },
      { ...waiting([]), latest_invoice: null },
    ]) {
      sdkWith(found, 'requires_payment_method');
      expect(await createStripeClient(TEST_KEY).subscriptions.firstPayment?.('sub_fake1')).toEqual({
        created: 1_700_000_000,
        paymentStatus: null,
      });
    }
  });

  it('cancels the payment first and the subscription after it, when nobody started to pay', async () => {
    const order: string[] = [];
    sdkWith(waiting([open('pi_1')]), 'requires_payment_method', order);
    await createStripeClient(TEST_KEY).subscriptions.cancelUnpaid?.('sub_fake1');
    expect(order).toEqual(['pi_1', 'subscription']);
  });

  it('cancels nothing when the payment has been started meanwhile, including a buyer who is acting', async () => {
    for (const status of ['requires_action', 'processing', 'requires_confirmation', 'succeeded']) {
      const order: string[] = [];
      sdkWith(waiting([open('pi_1')]), status, order);
      await expect(
        createStripeClient(TEST_KEY).subscriptions.cancelUnpaid?.('sub_fake1'),
      ).rejects.toThrow('has been started');
      expect(order, status).toEqual([]);
    }
  });

  it('cancels nothing when the subscription is no longer incomplete or has no open payment', async () => {
    for (const found of [waiting([open('pi_1')], 'active'), waiting([])]) {
      const order: string[] = [];
      sdkWith(found, 'requires_payment_method', order);
      await expect(
        createStripeClient(TEST_KEY).subscriptions.cancelUnpaid?.('sub_fake1'),
      ).rejects.toThrow('not waiting for a first payment');
      expect(order).toEqual([]);
    }
  });

  it('leaves the subscription when Stripe refuses to cancel the payment', async () => {
    const order: string[] = [];
    sdkWith(waiting([open('pi_1')]), 'requires_payment_method', order);
    sdk.resources['paymentIntents'] = {
      retrieve: vi.fn().mockResolvedValue({ status: 'requires_payment_method' }),
      cancel: vi.fn().mockRejectedValue(new Error('refused')),
    };
    await expect(
      createStripeClient(TEST_KEY).subscriptions.cancelUnpaid?.('sub_fake1'),
    ).rejects.toThrow('refused');
    expect(order).toEqual([]);
  });
});
