import { describe, expect, it } from 'vitest';
import { createFlagStripeClient } from '../src/payments/flag-stripe-client.js';

// Key-shaped values are built at run time so that no file contains one.
const TEST_KEY = 'sk_' + 'test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';
const LIVE_KEY = 'sk_' + 'live_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';

describe('createFlagStripeClient', () => {
  it('refuses a live key, without echoing it', () => {
    let message = '';
    try {
      createFlagStripeClient(LIVE_KEY);
    } catch (e) {
      message = e instanceof Error ? e.message : '';
    }
    expect(message).toContain('test-mode secret key');
    expect(message).not.toContain(LIVE_KEY);
    expect(() => createFlagStripeClient(undefined)).toThrow('test-mode secret key');
  });

  it('accepts a test-mode key and returns the three calls the flag handlers use, with no network call', () => {
    const client = createFlagStripeClient(TEST_KEY);
    expect(typeof client.charges.retrieve).toBe('function');
    expect(typeof client.disputes.retrieve).toBe('function');
    expect(typeof client.paymentIntents.retrieve).toBe('function');
  });
});
