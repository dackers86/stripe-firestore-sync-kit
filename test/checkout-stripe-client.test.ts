import Stripe from 'stripe';
import { describe, expect, it } from 'vitest';
import { STRIPE_API_VERSION, createStripeClient } from '../src/checkout/stripe-client.js';

// Key-shaped values are built at run time so that no file contains one.
const TEST_KEY = 'sk_' + 'test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';
const LIVE_KEY = 'sk_' + 'live_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';
const RESTRICTED_KEY = 'rk_' + 'test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';

describe('createStripeClient', () => {
  it('refuses live, restricted and malformed keys at the first read, without echoing them', () => {
    for (const key of [LIVE_KEY, RESTRICTED_KEY, '', undefined, 42, 'sk_test_', TEST_KEY + ' ']) {
      let message = '';
      try {
        createStripeClient(key);
      } catch (e) {
        message = e instanceof Error ? e.message : '';
      }
      expect(message, String(key)).toContain('test-mode secret key');
      if (typeof key === 'string' && key.length > 8) expect(message).not.toContain(key);
    }
  });

  it('accepts a test-mode key and returns the two narrow calls the kit uses, without any network call', () => {
    const client = createStripeClient(TEST_KEY);
    expect(typeof client.customers.create).toBe('function');
    expect(typeof client.checkout.sessions.create).toBe('function');
  });

  it('pins the API version that the locked stripe package pins, so an upgrade must be a conscious change', () => {
    expect(STRIPE_API_VERSION).toBe(Stripe.API_VERSION);
    expect(STRIPE_API_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}\.[a-z]+$/);
  });
});
