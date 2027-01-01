import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createSubscriptionSheetStripeClient } from '../src/payment-sheet/subscription-stripe-client.js';
import { resetSdk, sdk } from './support/fake-stripe-sdk.js';

vi.mock('stripe', async () => ({
  default: (await import('./support/fake-stripe-sdk.js')).FakeStripe,
}));

// Key-shaped values are built at run time so that no file contains one.
const TEST_KEY = 'sk_' + 'test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';
const EXPAND = ['latest_invoice.confirmation_secret', 'pending_setup_intent'];

beforeEach(resetSdk);

describe('createSubscriptionSheetStripeClient: subscriptions', () => {
  const subscription = (over: Record<string, unknown> = {}) => ({
    id: 'sub_fake1',
    object: 'subscription',
    status: 'incomplete',
    livemode: false,
    customer: 'cus_fake1',
    items: { data: [{ price: { id: 'price_fake1' } }, { price: { id: 'price_fake2' } }] },
    metadata: { firebaseUid: 'uid-1' },
    latest_invoice: {
      id: 'in_fake1',
      amount_due: 500,
      confirmation_secret: { client_secret: 'pi_fake1_secret_fake1', type: 'payment_intent' },
    },
    pending_setup_intent: null,
    lastResponse: { headers: {} },
    ...over,
  });

  it('lists the customer’s subscriptions to the price in every status and page, and answers the id and status only', async () => {
    const autoPagingToArray = vi.fn().mockResolvedValue([
      { id: 'sub_a', status: 'active', customer: 'cus_fake1', metadata: { x: 'y' } },
      { id: 'sub_b', status: 'canceled' },
    ]);
    const list = vi.fn(() => ({ autoPagingToArray }));
    sdk.resources['subscriptions'] = { list };
    const client = createSubscriptionSheetStripeClient(TEST_KEY);
    expect(
      await client.subscriptions.list({ customer: 'cus_fake1', price: 'price_fake1' }),
    ).toEqual([
      { id: 'sub_a', status: 'active' },
      { id: 'sub_b', status: 'canceled' },
    ]);
    expect(list).toHaveBeenCalledWith({
      customer: 'cus_fake1',
      price: 'price_fake1',
      status: 'all',
      limit: 100,
    });
    expect(autoPagingToArray).toHaveBeenCalledWith({ limit: 10_000 });
  });

  it('lists, expires and changes the Checkout Sessions of the customer as the Checkout client does', async () => {
    const sessions = {
      list: vi.fn(() => ({ autoPagingToArray: () => Promise.resolve([]) })),
      expire: vi.fn().mockResolvedValue({}),
      update: vi.fn().mockResolvedValue({}),
    };
    sdk.resources['checkout'] = { sessions };
    const client = createSubscriptionSheetStripeClient(TEST_KEY);
    expect(await client.checkout.sessions.list({ customer: 'cus_fake1' })).toEqual([]);
    await client.checkout.sessions.expire('cs_test_1');
    await client.checkout.sessions.update('cs_test_1', { metadata: { trialPriceId: '' } });
    expect(sessions.list).toHaveBeenCalledWith({ customer: 'cus_fake1', limit: 100 });
    expect(sessions.expire).toHaveBeenCalledWith('cs_test_1');
    expect(sessions.update).toHaveBeenCalledWith('cs_test_1', { metadata: { trialPriceId: '' } });
  });

  it('retrieves a subscription with the two client secrets expanded and copies only what the function reads', async () => {
    const retrieve = vi.fn().mockResolvedValue(subscription());
    sdk.resources['subscriptions'] = { retrieve };
    const client = createSubscriptionSheetStripeClient(TEST_KEY);
    expect(await client.subscriptions.retrieve('sub_fake1')).toEqual({
      id: 'sub_fake1',
      status: 'incomplete',
      livemode: false,
      customerId: 'cus_fake1',
      priceIds: ['price_fake1', 'price_fake2'],
      firebaseUid: 'uid-1',
      invoiceClientSecret: 'pi_fake1_secret_fake1',
      setupClientSecret: null,
    });
    expect(retrieve).toHaveBeenCalledWith('sub_fake1', { expand: EXPAND });
  });

  it('reads the customer id from an expanded customer, and null for a subscription with no user id in its metadata', async () => {
    const retrieve = vi
      .fn()
      .mockResolvedValueOnce(subscription({ customer: { id: 'cus_obj1' }, metadata: {} }));
    sdk.resources['subscriptions'] = { retrieve };
    const client = createSubscriptionSheetStripeClient(TEST_KEY);
    expect(await client.subscriptions.retrieve('sub_fake1')).toMatchObject({
      customerId: 'cus_obj1',
      firebaseUid: null,
    });
  });

  it('reads the setup intent secret of a trial, and null for an invoice or intent that was not expanded or has no secret', async () => {
    const retrieve = vi
      .fn()
      .mockResolvedValueOnce(
        subscription({
          latest_invoice: { id: 'in_fake1', confirmation_secret: null },
          pending_setup_intent: {
            id: 'seti_fake1',
            status: 'requires_payment_method',
            client_secret: 'seti_fake1_secret_fake1',
          },
        }),
      )
      .mockResolvedValueOnce(
        subscription({ latest_invoice: 'in_fake1', pending_setup_intent: 'seti_fake1' }),
      )
      .mockResolvedValueOnce(
        subscription({ latest_invoice: null, pending_setup_intent: { id: 'seti_x' } }),
      )
      .mockResolvedValueOnce(
        subscription({
          latest_invoice: { id: 'in_fake1', confirmation_secret: null },
          pending_setup_intent: {
            id: 'seti_done',
            status: 'succeeded', // the payment method is set: Stripe still returns the intent
            client_secret: 'seti_done_secret_done',
          },
        }),
      );
    sdk.resources['subscriptions'] = { retrieve };
    const client = createSubscriptionSheetStripeClient(TEST_KEY);
    expect(await client.subscriptions.retrieve('sub_fake1')).toMatchObject({
      invoiceClientSecret: null,
      setupClientSecret: 'seti_fake1_secret_fake1',
    });
    expect(await client.subscriptions.retrieve('sub_fake1')).toMatchObject({
      invoiceClientSecret: null,
      setupClientSecret: null,
    });
    expect(await client.subscriptions.retrieve('sub_fake1')).toMatchObject({
      invoiceClientSecret: null,
      setupClientSecret: null,
    });
    expect(await client.subscriptions.retrieve('sub_fake1')).toMatchObject({
      setupClientSecret: null, // a succeeded setup intent has nothing left to confirm
    });
  });

  it('answers null for a subscription Stripe does not have, and rejects for any other failure', async () => {
    const retrieve = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error('No such subscription'), { code: 'resource_missing' }),
      )
      .mockRejectedValueOnce(Object.assign(new Error('rate limited'), { code: 'rate_limit' }));
    sdk.resources['subscriptions'] = { retrieve };
    const client = createSubscriptionSheetStripeClient(TEST_KEY);
    expect(await client.subscriptions.retrieve('sub_gone')).toBeNull();
    await expect(client.subscriptions.retrieve('sub_x')).rejects.toThrow('rate limited');
  });

  it('creates the subscription with exactly the params it was given, the expand list and the idempotency key', async () => {
    const create = vi.fn().mockResolvedValue(subscription());
    sdk.resources['subscriptions'] = { create };
    const client = createSubscriptionSheetStripeClient(TEST_KEY);
    const params = {
      customer: 'cus_fake1',
      items: [{ price: 'price_fake1', quantity: 2 }],
      payment_behavior: 'default_incomplete' as const,
      payment_settings: { save_default_payment_method: 'on_subscription' as const },
      metadata: { firebaseUid: 'uid-1' },
    };
    const result = await client.subscriptions.create(params, { idempotencyKey: 'kit-sub-1' });
    expect(result).toMatchObject({ id: 'sub_fake1', invoiceClientSecret: 'pi_fake1_secret_fake1' });
    expect(create).toHaveBeenCalledWith(
      { ...params, expand: EXPAND },
      { idempotencyKey: 'kit-sub-1' },
    );
    const sent = create.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(sent).not.toHaveProperty('trial_period_days');
    expect(sent).not.toHaveProperty('trial_settings');
  });

  it('sends the trial length only when one is given, and rejects with the failure of Stripe', async () => {
    const create = vi
      .fn()
      .mockResolvedValueOnce(subscription())
      .mockRejectedValueOnce(new Error('declined'));
    sdk.resources['subscriptions'] = { create };
    const client = createSubscriptionSheetStripeClient(TEST_KEY);
    const params = {
      customer: 'cus_fake1',
      items: [{ price: 'price_fake1', quantity: 1 }],
      payment_behavior: 'default_incomplete' as const,
      payment_settings: { save_default_payment_method: 'on_subscription' as const },
      metadata: { firebaseUid: 'uid-1' },
      trial_period_days: 14,
      trial_settings: { end_behavior: { missing_payment_method: 'cancel' as const } },
    };
    await client.subscriptions.create(params, { idempotencyKey: 'k' });
    expect((create.mock.calls[0]?.[0] as { trial_period_days?: number }).trial_period_days).toBe(
      14,
    );
    expect(create.mock.calls[0]?.[0]).toMatchObject({
      trial_settings: { end_behavior: { missing_payment_method: 'cancel' } },
    });
    await expect(client.subscriptions.create(params, { idempotencyKey: 'k' })).rejects.toThrow(
      'declined',
    );
  });

  it('says whether Stripe answered a repeated request, whatever the case of the header', async () => {
    const create = vi
      .fn()
      .mockResolvedValueOnce(subscription())
      .mockResolvedValueOnce(
        subscription({ lastResponse: { headers: { 'idempotent-replayed': 'true' } } }),
      )
      .mockResolvedValueOnce(
        subscription({ lastResponse: { headers: { 'Idempotent-Replayed': 'true' } } }),
      );
    sdk.resources['subscriptions'] = { create };
    const client = createSubscriptionSheetStripeClient(TEST_KEY);
    const params = {
      customer: 'cus_fake1',
      items: [{ price: 'price_fake1', quantity: 1 }],
      payment_behavior: 'default_incomplete' as const,
      payment_settings: { save_default_payment_method: 'on_subscription' as const },
      metadata: { firebaseUid: 'uid-1' },
    };
    const answers = [
      await client.subscriptions.create(params, { idempotencyKey: 'k' }),
      await client.subscriptions.create(params, { idempotencyKey: 'k' }),
      await client.subscriptions.create(params, { idempotencyKey: 'k' }),
    ];
    expect(answers.map((a) => a.replayed)).toEqual([false, true, true]);
  });

  it('ends a subscription through the same guarded read as Checkout: only an unpaid first payment is voided', async () => {
    const retrieveSub = vi.fn().mockResolvedValue({
      id: 'sub_fake1',
      status: 'incomplete',
      latest_invoice: {
        id: 'in_fake1',
        payments: {
          data: [
            { status: 'open', payment: { type: 'payment_intent', payment_intent: 'pi_fake1' } },
          ],
        },
      },
    });
    const retrieveIntent = vi
      .fn()
      .mockResolvedValueOnce({ id: 'pi_fake1', status: 'requires_payment_method' })
      .mockResolvedValueOnce({ id: 'pi_fake1', status: 'processing' });
    const voidInvoice = vi.fn().mockResolvedValue({});
    sdk.resources['subscriptions'] = { retrieve: retrieveSub };
    sdk.resources['paymentIntents'] = { retrieve: retrieveIntent };
    sdk.resources['invoices'] = { voidInvoice };
    const client = createSubscriptionSheetStripeClient(TEST_KEY);
    await client.subscriptions.cancelUnpaid?.('sub_fake1');
    expect(voidInvoice).toHaveBeenCalledWith('in_fake1');
    await expect(client.subscriptions.cancelUnpaid?.('sub_fake1')).rejects.toThrow(
      'the first payment has been started',
    );
    expect(voidInvoice).toHaveBeenCalledTimes(1);
  });

  it('cancels a trial only while nothing was started on its setup', async () => {
    const read = (status: string, setup: string | null, method: string | null = null) => ({
      id: 'sub_fake1',
      status,
      default_payment_method: method,
      pending_setup_intent: setup === null ? null : { id: 'seti_fake1', status: setup },
    });
    const retrieveSub = vi.fn().mockResolvedValue(read('trialing', 'requires_payment_method'));
    const cancel = vi.fn().mockResolvedValue({});
    sdk.resources['subscriptions'] = { retrieve: retrieveSub, cancel };
    const client = createSubscriptionSheetStripeClient(TEST_KEY);
    await client.subscriptions.cancelTrial?.('sub_fake1');
    expect(cancel.mock.calls).toEqual([['sub_fake1']]);
    expect(retrieveSub).toHaveBeenCalledWith('sub_fake1', { expand: ['pending_setup_intent'] });

    for (const refused of [
      read('active', 'requires_payment_method'),
      read('trialing', 'requires_action'),
      read('trialing', 'succeeded'),
      read('trialing', null),
      read('trialing', 'requires_payment_method', 'pm_fake1'),
    ]) {
      retrieveSub.mockResolvedValueOnce(refused);
      await expect(client.subscriptions.cancelTrial?.('sub_fake1')).rejects.toThrow(
        'the trial has been started',
      );
    }
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
