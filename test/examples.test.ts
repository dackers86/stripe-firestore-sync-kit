import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as checkoutAndPortal from '../examples/checkout-and-portal/index.js';
import * as entitlementClaims from '../examples/entitlement-claims/index.js';

// The examples are type-checked and imported by this test, so they cannot drift from the kit's exports without failing the checks.

const EXAMPLE_FILES = [
  '../examples/checkout-and-portal/index.ts',
  '../examples/entitlement-claims/index.ts',
];

describe('checkout and portal example', () => {
  it('exports the checkout and portal callables and the webhook function', () => {
    expect(typeof checkoutAndPortal.createCheckout).toBe('function');
    expect(typeof checkoutAndPortal.openPortal).toBe('function');
    expect(typeof checkoutAndPortal.stripeWebhook).toBe('function');
  });
});

describe('entitlement claims example', () => {
  it('exports the webhook function and the claim reader', () => {
    expect(typeof entitlementClaims.stripeWebhook).toBe('function');
    expect(typeof entitlementClaims.readAccess).toBe('function');
  });
});

describe('example files', () => {
  it('hold no key-shaped value and no real-looking price id', () => {
    for (const file of EXAMPLE_FILES) {
      const text = readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8');
      expect(text, file).not.toMatch(/\b(sk|rk|pk)_(test|live)_[A-Za-z0-9]/);
      expect(text, file).not.toMatch(/whsec_[A-Za-z0-9]/);
      for (const id of text.match(/price_[A-Za-z0-9_]+/g) ?? []) {
        expect(id.startsWith('price_REPLACE_ME'), `${file}: ${id}`).toBe(true);
      }
    }
  });
});
