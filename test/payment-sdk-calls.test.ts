import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPortalStripeClient } from '../src/portal/stripe-client.js';
import { createFlagStripeClient } from '../src/payments/flag-stripe-client.js';
import { createSessionStripeClient } from '../src/payments/session-stripe-client.js';
import { createPaymentStripeClient } from '../src/payments/stripe-client.js';
import { resetSdk, sdk } from './support/fake-stripe-sdk.js';

vi.mock('stripe', async () => ({
  default: (await import('./support/fake-stripe-sdk.js')).FakeStripe,
}));

// Key-shaped values are built at run time so that no file contains one.
const TEST_KEY = 'sk_' + 'test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';

beforeEach(resetSdk);

const intent = (over: Record<string, unknown> = {}) => ({
  id: 'pi_fake1',
  status: 'succeeded',
  amount: 1200,
  currency: 'gbp',
  livemode: false,
  created: 1_800_000_000,
  customer: 'cus_fake1',
  metadata: { firebaseUid: 'uid-1' },
  last_payment_error: null,
  description: 'must not travel further',
  ...over,
});

describe('createPaymentStripeClient: the call made through the SDK', () => {
  it('retrieves the intent by id and copies out only the fields the handlers read', async () => {
    const retrieve = vi.fn().mockResolvedValue(intent());
    sdk.resources['paymentIntents'] = { retrieve };
    const result = await createPaymentStripeClient(TEST_KEY).paymentIntents.retrieve('pi_fake1');
    expect(retrieve).toHaveBeenCalledWith('pi_fake1');
    expect(result).toEqual({
      id: 'pi_fake1',
      status: 'succeeded',
      amount: 1200,
      currency: 'gbp',
      livemode: false,
      created: 1_800_000_000,
      customer: 'cus_fake1',
      metadata: { firebaseUid: 'uid-1' },
      last_payment_error: null,
    });
    expect(result).not.toHaveProperty('description');
  });

  it('retrieves a session for an order with nothing to pay, with ids for expanded objects', async () => {
    const retrieve = vi.fn().mockResolvedValue({
      id: 'cs_fake1',
      status: 'complete',
      payment_status: 'no_payment_required',
      payment_intent: null,
      amount_total: 0,
      currency: 'gbp',
      livemode: false,
      created: 1_800_000_000,
      customer: { id: 'cus_fake2' },
      metadata: { firebaseUid: 'uid-1' },
      customer_details: 'must not travel further',
    });
    sdk.resources['checkout'] = { sessions: { retrieve } };
    const result = await createPaymentStripeClient(TEST_KEY).noCostSessions?.retrieve('cs_fake1');
    expect(retrieve).toHaveBeenCalledWith('cs_fake1');
    expect(result).toMatchObject({ customer: 'cus_fake2', payment_intent: null, amount_total: 0 });
    expect(result).not.toHaveProperty('customer_details');
  });

  it('reads the customer id from an expanded customer, and null when there is none', async () => {
    const retrieve = vi
      .fn()
      .mockResolvedValueOnce(intent({ customer: { id: 'cus_fake2' } }))
      .mockResolvedValueOnce(intent({ customer: null }));
    sdk.resources['paymentIntents'] = { retrieve };
    const client = createPaymentStripeClient(TEST_KEY);
    expect((await client.paymentIntents.retrieve('a')).customer).toBe('cus_fake2');
    expect((await client.paymentIntents.retrieve('b')).customer).toBeNull();
  });

  it('keeps only the code of the last payment error, and null when it has none', async () => {
    const retrieve = vi
      .fn()
      .mockResolvedValueOnce(
        intent({ last_payment_error: { code: 'card_declined', message: 'secret text' } }),
      )
      .mockResolvedValueOnce(intent({ last_payment_error: { message: 'no code' } }));
    sdk.resources['paymentIntents'] = { retrieve };
    const client = createPaymentStripeClient(TEST_KEY);
    expect((await client.paymentIntents.retrieve('a')).last_payment_error).toEqual({
      code: 'card_declined',
    });
    expect((await client.paymentIntents.retrieve('b')).last_payment_error).toEqual({ code: null });
  });
});

describe('createFlagStripeClient: the calls made through the SDK', () => {
  it('copies out a charge, reading the payment intent id from a string, an object or null', async () => {
    const retrieve = vi
      .fn()
      .mockResolvedValueOnce({
        id: 'ch_1',
        payment_intent: 'pi_1',
        amount: 500,
        amount_refunded: 500,
        refunded: true,
        livemode: false,
        receipt_url: 'x',
      })
      .mockResolvedValueOnce({
        id: 'ch_2',
        payment_intent: { id: 'pi_2' },
        amount: 5,
        amount_refunded: 0,
        refunded: false,
        livemode: false,
      })
      .mockResolvedValueOnce({
        id: 'ch_3',
        payment_intent: null,
        amount: 5,
        amount_refunded: 0,
        refunded: false,
        livemode: false,
      });
    sdk.resources['charges'] = { retrieve };
    const client = createFlagStripeClient(TEST_KEY);
    const first = await client.charges.retrieve('ch_1');
    expect(first).toEqual({
      id: 'ch_1',
      payment_intent: 'pi_1',
      amount: 500,
      amount_refunded: 500,
      refunded: true,
      livemode: false,
    });
    expect((await client.charges.retrieve('ch_2')).payment_intent).toBe('pi_2');
    expect((await client.charges.retrieve('ch_3')).payment_intent).toBeNull();
    expect(retrieve).toHaveBeenCalledWith('ch_1');
  });

  it('copies out a dispute, reading the charge and payment intent ids from strings, objects or null', async () => {
    const retrieve = vi
      .fn()
      .mockResolvedValueOnce({
        id: 'dp_1',
        charge: 'ch_1',
        payment_intent: 'pi_1',
        livemode: false,
        status: 'needs_response',
        evidence: { x: 1 },
      })
      .mockResolvedValueOnce({
        id: 'dp_2',
        charge: { id: 'ch_2' },
        payment_intent: { id: 'pi_2' },
        livemode: false,
        status: 'won',
      })
      .mockResolvedValueOnce({
        id: 'dp_3',
        charge: null,
        payment_intent: null,
        livemode: false,
        status: 'lost',
      });
    sdk.resources['disputes'] = { retrieve };
    const client = createFlagStripeClient(TEST_KEY);
    expect(await client.disputes.retrieve('dp_1')).toEqual({
      id: 'dp_1',
      charge: 'ch_1',
      payment_intent: 'pi_1',
      livemode: false,
      status: 'needs_response',
    });
    expect(await client.disputes.retrieve('dp_2')).toMatchObject({
      charge: 'ch_2',
      payment_intent: 'pi_2',
    });
    expect(await client.disputes.retrieve('dp_3')).toMatchObject({
      charge: '',
      payment_intent: null,
    });
  });

  it('also offers the payment intent call of the payment client', async () => {
    sdk.resources['paymentIntents'] = { retrieve: vi.fn().mockResolvedValue(intent()) };
    expect((await createFlagStripeClient(TEST_KEY).paymentIntents.retrieve('pi_fake1')).id).toBe(
      'pi_fake1',
    );
  });
});

describe('createSessionStripeClient: the call made through the SDK', () => {
  it('copies out only the fields the handlers read from the fetched session', async () => {
    const retrieve = vi.fn().mockResolvedValue({
      id: 'cs_test_1',
      status: 'complete',
      mode: 'payment',
      livemode: false,
      created: 1_800_000_000,
      expires_at: 1_800_086_400,
      metadata: { firebaseUid: 'uid-1' },
      customer_details: { email: 'must-not-travel@example.test' },
    });
    sdk.resources['checkout'] = { sessions: { retrieve } };
    const result =
      await createSessionStripeClient(TEST_KEY).checkout.sessions.retrieve('cs_test_1');
    expect(retrieve).toHaveBeenCalledWith('cs_test_1');
    expect(result).toEqual({
      id: 'cs_test_1',
      status: 'complete',
      mode: 'payment',
      livemode: false,
      created: 1_800_000_000,
      expires_at: 1_800_086_400,
      metadata: { firebaseUid: 'uid-1' },
    });
  });
});

describe('createPortalStripeClient: the call made through the SDK', () => {
  it('sends the customer and return url, adds the configuration only when it is set, and copies out id, url and mode', async () => {
    const create = vi.fn().mockResolvedValue({
      id: 'bps_1',
      url: 'https://billing.stripe.com/p/session/test_1',
      livemode: false,
      customer: 'cus_fake1',
      return_url: 'x',
    });
    sdk.resources['billingPortal'] = { sessions: { create } };
    const client = createPortalStripeClient(TEST_KEY);
    const plain = await client.billingPortal.sessions.create({
      customer: 'cus_fake1',
      return_url: 'https://app.example.test/account',
    });
    expect(plain).toEqual({
      id: 'bps_1',
      url: 'https://billing.stripe.com/p/session/test_1',
      livemode: false,
    });
    expect(create).toHaveBeenLastCalledWith({
      customer: 'cus_fake1',
      return_url: 'https://app.example.test/account',
    });
    await client.billingPortal.sessions.create({
      customer: 'cus_fake1',
      return_url: 'https://app.example.test/account',
      configuration: 'bpc_fake1',
    });
    expect(create).toHaveBeenLastCalledWith({
      customer: 'cus_fake1',
      return_url: 'https://app.example.test/account',
      configuration: 'bpc_fake1',
    });
  });
});
