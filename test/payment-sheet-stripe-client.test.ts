import { beforeEach, describe, expect, it, vi } from 'vitest';
import { STRIPE_API_VERSION } from '../src/checkout/stripe-client.js';
import { createPaymentSheetStripeClient } from '../src/payment-sheet/stripe-client.js';
import { resetSdk, sdk } from './support/fake-stripe-sdk.js';

vi.mock('stripe', async () => ({
  default: (await import('./support/fake-stripe-sdk.js')).FakeStripe,
}));

// Key-shaped values are built at run time so that no file contains one.
const TEST_KEY = 'sk_' + 'test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';
const PUBLISHABLE_KEY = 'pk_' + 'live_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';

beforeEach(resetSdk);

describe('createPaymentSheetStripeClient: the key', () => {
  it('refuses publishable and malformed keys before a client exists, without echoing them', () => {
    for (const key of [PUBLISHABLE_KEY, '', undefined, 42, 'sk_test_', TEST_KEY + ' ']) {
      let message = '';
      try {
        createPaymentSheetStripeClient(key);
      } catch (e) {
        message = e instanceof Error ? e.message : '';
      }
      expect(message, String(key)).toContain('secret or restricted key');
      if (typeof key === 'string' && key.length > 8) expect(message).not.toContain(key);
    }
    expect(sdk.constructed).toEqual([]);
  });

  it('builds the SDK client with the key, the pinned API version and two network retries, and makes no call', () => {
    createPaymentSheetStripeClient(TEST_KEY);
    expect(sdk.constructed).toEqual([
      [TEST_KEY, { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 2, timeout: 10_000 }],
    ]);
  });
});

describe('createPaymentSheetStripeClient: the calls made through the SDK', () => {
  it('reads the email of a customer and sets only the email on an update', async () => {
    const retrieve = vi
      .fn()
      .mockResolvedValueOnce({ id: 'cus_fake1', email: 'a@example.test', name: 'x' })
      .mockResolvedValueOnce({ id: 'cus_fake2', deleted: true });
    const update = vi.fn().mockResolvedValue({ id: 'cus_fake1' });
    sdk.resources['customers'] = { retrieve, update };
    const client = createPaymentSheetStripeClient(TEST_KEY);
    expect(await client.customers.retrieve?.('cus_fake1')).toEqual({
      deleted: false,
      email: 'a@example.test',
    });
    expect(await client.customers.retrieve?.('cus_fake2')).toEqual({ deleted: true });
    await client.customers.update?.('cus_fake1', { email: 'b@example.test' });
    expect(update).toHaveBeenCalledWith('cus_fake1', { email: 'b@example.test' });
  });

  it('passes the customer params and the idempotency key unchanged', async () => {
    const create = vi.fn().mockResolvedValue({ id: 'cus_fake1', extra: 'x' });
    sdk.resources['customers'] = { create };
    const client = createPaymentSheetStripeClient(TEST_KEY);
    const params = { metadata: { firebaseUid: 'uid-1' } };
    expect(await client.customers.create(params, { idempotencyKey: 'key-1' })).toEqual({
      id: 'cus_fake1',
      extra: 'x',
    });
    expect(create).toHaveBeenCalledWith(params, { idempotencyKey: 'key-1' });
  });

  it('retrieves a price and copies only the fields the function reads', async () => {
    const retrieve = vi.fn().mockResolvedValue({
      id: 'price_fake1',
      object: 'price',
      active: true,
      livemode: false,
      currency: 'eur',
      unit_amount: 1099,
      recurring: null,
      metadata: { note: 'x' },
      product: 'prod_fake1',
    });
    sdk.resources['prices'] = { retrieve };
    const client = createPaymentSheetStripeClient(TEST_KEY);
    expect(await client.prices.retrieve('price_fake1')).toEqual({
      id: 'price_fake1',
      active: true,
      livemode: false,
      currency: 'eur',
      unit_amount: 1099,
      recurring: null,
    });
    expect(retrieve).toHaveBeenCalledWith('price_fake1');
  });

  it('answers null for a price Stripe does not have, and rejects for any other failure', async () => {
    const retrieve = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error('No such price'), { code: 'resource_missing' }),
      )
      .mockRejectedValueOnce(Object.assign(new Error('rate limited'), { code: 'rate_limit' }));
    sdk.resources['prices'] = { retrieve };
    const client = createPaymentSheetStripeClient(TEST_KEY);
    expect(await client.prices.retrieve('price_gone1')).toBeNull();
    await expect(client.prices.retrieve('price_x1')).rejects.toThrow('rate limited');
  });

  it('creates the ephemeral key for the customer with the API version it was given, and answers the secret and the mode only', async () => {
    const create = vi
      .fn()
      .mockResolvedValue({ id: 'ephkey_1', secret: 'ek_test_fake1', livemode: false, expires: 1 });
    sdk.resources['ephemeralKeys'] = { create };
    const client = createPaymentSheetStripeClient(TEST_KEY);
    expect(
      await client.ephemeralKeys.create(
        { customer: 'cus_fake1' },
        { apiVersion: '2026-12-16.endive' },
      ),
    ).toEqual({ secret: 'ek_test_fake1', livemode: false });
    expect(create).toHaveBeenCalledWith(
      { customer: 'cus_fake1' },
      { apiVersion: '2026-12-16.endive' },
    );
  });

  it('creates the payment intent with exactly the params it was given and answers the id, the client secret and the mode only', async () => {
    const create = vi.fn().mockResolvedValue({
      id: 'pi_fake1',
      client_secret: 'pi_fake1_secret_fake1',
      livemode: false,
      amount: 1099,
      customer: 'cus_fake1',
    });
    sdk.resources['paymentIntents'] = { create };
    const client = createPaymentSheetStripeClient(TEST_KEY);
    const params = {
      amount: 1099,
      currency: 'eur',
      customer: 'cus_fake1',
      automatic_payment_methods: { enabled: true as const },
      metadata: { firebaseUid: 'uid-1' },
    };
    expect(await client.paymentIntents.create(params, { idempotencyKey: 'key-1' })).toEqual({
      id: 'pi_fake1',
      client_secret: 'pi_fake1_secret_fake1',
      livemode: false,
    });
    expect(create).toHaveBeenCalledWith(params, { idempotencyKey: 'key-1' });
  });
});
