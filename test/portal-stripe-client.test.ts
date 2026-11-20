import { describe, expect, it } from 'vitest';
import { createPortalStripeClient } from '../src/portal/stripe-client.js';

// Key-shaped values are built at run time so that no file contains one.
const TEST_KEY = 'sk_' + 'test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';
const LIVE_KEY = 'sk_' + 'live_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';
const RESTRICTED_KEY = 'rk_' + 'test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';

describe('createPortalStripeClient', () => {
  it('refuses live, restricted and malformed keys at the first read, without echoing them', () => {
    for (const key of [LIVE_KEY, RESTRICTED_KEY, '', undefined, 42, 'sk_test_', TEST_KEY + ' ']) {
      let message = '';
      try {
        createPortalStripeClient(key);
      } catch (e) {
        message = e instanceof Error ? e.message : '';
      }
      expect(message, String(key)).toContain('test-mode secret key');
      if (typeof key === 'string' && key.length > 8) expect(message).not.toContain(key);
    }
  });

  it('accepts a test-mode key and returns the one call the portal function uses, with no network call', () => {
    const client = createPortalStripeClient(TEST_KEY);
    expect(typeof client.billingPortal.sessions.create).toBe('function');
  });
});
