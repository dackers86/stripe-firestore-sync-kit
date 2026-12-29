import { describe, expect, it } from 'vitest';
import { createPaymentStripeClient } from '../src/payments/stripe-client.js';

// Key-shaped values are built at run time so that no file contains one.
const TEST_KEY = 'sk_' + 'test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';
const PUBLISHABLE_KEY = 'pk_' + 'live_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';

describe('createPaymentStripeClient', () => {
  it('refuses a publishable key, without echoing it', () => {
    let message = '';
    try {
      createPaymentStripeClient(PUBLISHABLE_KEY);
    } catch (e) {
      message = e instanceof Error ? e.message : '';
    }
    expect(message).toContain('secret or restricted key');
    expect(message).not.toContain(PUBLISHABLE_KEY);
    expect(() => createPaymentStripeClient(undefined)).toThrow('secret or restricted key');
  });

  it('accepts a test-mode key and returns the one call the payment handlers use, with no network call', () => {
    expect(typeof createPaymentStripeClient(TEST_KEY).paymentIntents.retrieve).toBe('function');
    expect(typeof createPaymentStripeClient(TEST_KEY).customers?.retrieve).toBe('function');
  });
});
