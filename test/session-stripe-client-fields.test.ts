import { describe, expect, it, vi } from 'vitest';
import { createSessionStripeClient } from '../src/payments/session-stripe-client.js';

const answer = vi.hoisted((): { value: unknown } => ({ value: undefined }));
vi.mock('stripe', () => ({
  default: class {
    checkout = { sessions: { retrieve: () => Promise.resolve(answer.value) } };
  },
}));

// Built at run time so that no file contains a key-shaped value.
const TEST_KEY = 'sk_' + 'test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';

describe('the session client copies out the customer and the subscription as ids', () => {
  it.each([
    ['cus_1', 'sub_1', 'cus_1', 'sub_1'],
    [{ id: 'cus_1' }, { id: 'sub_1' }, 'cus_1', 'sub_1'],
    [null, null, null, null],
  ])('reads %o and %o', async (customer, subscription, customerId, subscriptionId) => {
    answer.value = { id: 'cs_test_1', customer, subscription, customer_email: 'left out' };
    const read = await createSessionStripeClient(TEST_KEY).checkout.sessions.retrieve('cs_test_1');
    expect(read).toMatchObject({ customer: customerId, subscription: subscriptionId });
    expect(read).not.toHaveProperty('customer_email');
  });

  it.each([
    ['pi_1', 'pi_1'],
    [{ id: 'pi_1' }, 'pi_1'],
    [null, null],
  ])('reads the PaymentIntent %o as %o', async (paymentIntent, expected) => {
    answer.value = { id: 'cs_test_1', payment_intent: paymentIntent };
    const read = await createSessionStripeClient(TEST_KEY).checkout.sessions.retrieve('cs_test_1');
    expect(read).toMatchObject({ payment_intent: expected });
  });
});
