import { describe, expect, it } from 'vitest';
import { createEntitlementsStripeClient } from '../src/entitlements/stripe-client.js';

// Key-shaped values are built at run time so that no file contains one.
const TEST_KEY = 'sk_' + 'test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';
const LIVE_KEY = 'sk_' + 'live_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';

describe('createEntitlementsStripeClient', () => {
  it('refuses a live key, without echoing it', () => {
    let message = '';
    try {
      createEntitlementsStripeClient(LIVE_KEY);
    } catch (e) {
      message = e instanceof Error ? e.message : '';
    }
    expect(message).toContain('test-mode secret key');
    expect(message).not.toContain(LIVE_KEY);
    expect(() => createEntitlementsStripeClient(undefined)).toThrow('test-mode secret key');
  });

  it('accepts a test-mode key and returns the two calls the entitlement handler uses, with no network call', () => {
    const client = createEntitlementsStripeClient(TEST_KEY);
    expect(typeof client.customers.retrieve).toBe('function');
    expect(typeof client.entitlements.listActive).toBe('function');
  });
});
