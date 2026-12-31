import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clientMode } from '../src/mode.js';
import { endUnpaid } from '../src/payment-sheet/end-unpaid.js';
import { createSubscriptionSheetStripeClient } from '../src/payment-sheet/subscription-stripe-client.js';
import { resetSdk, sdk } from './support/fake-stripe-sdk.js';

vi.mock('stripe', async () => ({
  default: (await import('./support/fake-stripe-sdk.js')).FakeStripe,
}));

// Key-shaped values are built at run time so that no file contains one.
const TEST_KEY = 'sk_' + 'test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';

beforeEach(resetSdk);

/** Ends through the kit's own Stripe client one unpaid subscription, as Stripe would answer it, and returns the void call. */
async function voidsFor(change: Record<string, unknown>) {
  const subscription = {
    id: 'sub_fake1',
    status: 'incomplete',
    livemode: false,
    customer: 'cus_fake1',
    items: { data: [{ price: { id: 'price_fake1' } }] },
    metadata: { firebaseUid: 'uid-1' },
    pending_setup_intent: null,
    latest_invoice: {
      id: 'in_fake1',
      payments: {
        data: [{ status: 'open', payment: { type: 'payment_intent', payment_intent: 'pi_fake1' } }],
      },
    },
    ...change,
  };
  const voidInvoice = vi.fn().mockResolvedValue({});
  sdk.resources['subscriptions'] = {
    list: () => ({ autoPagingToArray: () => Promise.resolve([subscription]) }),
    retrieve: () => Promise.resolve(subscription),
  };
  sdk.resources['paymentIntents'] = {
    retrieve: () => Promise.resolve({ status: 'requires_payment_method' }),
  };
  sdk.resources['invoices'] = { voidInvoice };
  const client = createSubscriptionSheetStripeClient(TEST_KEY);
  await endUnpaid({
    subscriptions: client.subscriptions,
    stripeMode: clientMode(client),
    customerId: 'cus_fake1',
    uid: 'uid-1',
    prices: ['price_fake1'],
  });
  return voidInvoice;
}

describe('ending an unpaid subscription through the kit’s Stripe client', () => {
  it('voids the first invoice of the user’s own subscription', async () => {
    expect(await voidsFor({})).toHaveBeenCalledWith('in_fake1');
  });

  it.each([
    ['another customer', { customer: 'cus_other' }],
    ['another customer, expanded', { customer: { id: 'cus_other' } }],
    ['another user', { metadata: { firebaseUid: 'uid-2' } }],
    ['no user', { metadata: {} }],
    ['live mode', { livemode: true }],
  ])('never voids for a subscription of %s', async (_name, change) => {
    expect(await voidsFor(change)).not.toHaveBeenCalled();
  });
});
